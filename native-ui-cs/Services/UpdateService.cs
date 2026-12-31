using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using BgmStudio.Models;

namespace BgmStudio.Services;

public sealed class UpdateService : IDisposable
{
    public const string ReleasePageUrl = "https://github.com/crazyzhang277/short-drama-bgm/releases";
    private const string LatestYmlUrl = "https://github.com/crazyzhang277/short-drama-bgm/releases/latest/download/latest.yml";
    private const string DownloadBaseUrl = "https://github.com/crazyzhang277/short-drama-bgm/releases/latest/download/";

    private readonly HttpClient _http;
    private readonly string _pendingDir;
    private CancellationTokenSource? _downloadCts;

    public UpdateState State { get; } = new();
    public event Action<UpdateState>? StateChanged;

    public UpdateService(string currentVersion)
    {
        State.CurrentVersion = string.IsNullOrWhiteSpace(currentVersion) ? "0.5.7" : currentVersion;
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(30) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"BgmStudio/{State.CurrentVersion}");
        _pendingDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "short-drama-bgm-updater",
            "pending");
    }

    private void Notify() => StateChanged?.Invoke(State);

    public async Task CheckAsync(CancellationToken ct = default, bool silent = false)
    {
        if (State.Status is "checking" or "downloading" or "installing") return;
        if (!silent)
        {
            State.Status = "checking";
            State.ErrorMessage = "";
            Notify();
        }

        try
        {
            using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            reqCts.CancelAfter(TimeSpan.FromSeconds(15));
            var yml = (await _http.GetStringAsync(LatestYmlUrl, reqCts.Token)).Replace("\r\n", "\n");

            var version = MatchYml(yml, @"^version:\s*(.+)$");
            var path = MatchYml(yml, @"^path:\s*(.+)$");
            var sha512 = MatchYml(yml, @"^sha512:\s*(.+)$");
            var sizeStr = MatchYml(yml, @"^\s+size:\s*(\d+)$");
            var releaseDate = MatchYml(yml, @"^releaseDate:\s*'?([^'\r\n]+)'?$");

            if (string.IsNullOrWhiteSpace(version) || string.IsNullOrWhiteSpace(path))
                throw new InvalidOperationException("更新清单格式异常");

            if (CompareSemVer(version, State.CurrentVersion) <= 0)
            {
                State.Status = "not-available";
                State.LatestVersion = version;
                Notify();
                return;
            }

            State.LatestVersion = version;
            State.DownloadUrl = DownloadBaseUrl + Uri.EscapeDataString(path.Trim());
            State.ExpectedSha512 = sha512.Trim();
            State.SizeBytes = long.TryParse(sizeStr, out var s) ? s : 0;
            State.ReleaseDate = releaseDate.Trim();
            State.Status = "available";
            Notify();

            // Fetch release notes in background (best effort)
            try
            {
                using var notesCts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                using var req = new HttpRequestMessage(HttpMethod.Get,
                    $"https://api.github.com/repos/crazyzhang277/short-drama-bgm/releases/tags/v{Uri.EscapeDataString(version)}");
                req.Headers.Accept.ParseAdd("application/vnd.github+json");
                using var res = await _http.SendAsync(req, notesCts.Token);
                if (res.IsSuccessStatusCode)
                {
                    using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(notesCts.Token));
                    if (doc.RootElement.TryGetProperty("body", out var body))
                    {
                        State.ReleaseNotes = body.GetString() ?? "";
                        Notify();
                    }
                }
            }
            catch { /* release notes are optional */ }
        }
        catch (Exception ex)
        {
            if (silent)
            {
                if (State.Status == "checking") State.Status = "idle";
                return;
            }
            State.Status = "error";
            State.ErrorMessage = $"检查更新失败：{ex.Message}";
            Notify();
        }
    }

    public async Task DownloadAsync()
    {
        if (State.Status is not ("available" or "error") || string.IsNullOrWhiteSpace(State.DownloadUrl)) return;

        Directory.CreateDirectory(_pendingDir);
        var fileName = Path.GetFileName(new Uri(State.DownloadUrl).LocalPath);
        if (string.IsNullOrWhiteSpace(fileName)) fileName = $"short-drama-bgm-setup-{State.LatestVersion}.exe";
        var targetPath = Path.Combine(_pendingDir, fileName);
        var tempPath = targetPath + ".download";

        _downloadCts?.Dispose();
        _downloadCts = new CancellationTokenSource();
        var ct = _downloadCts.Token;

        State.Status = "downloading";
        State.Percent = 0;
        State.Transferred = 0;
        State.SpeedBytesPerSec = 0;
        State.ErrorMessage = "";
        Notify();

        try
        {
            using var response = await _http.GetAsync(State.DownloadUrl, HttpCompletionOption.ResponseHeadersRead, ct);
            response.EnsureSuccessStatusCode();
            var total = response.Content.Headers.ContentLength ?? State.SizeBytes;
            if (total > 0) State.SizeBytes = total;

            await using (var remote = await response.Content.ReadAsStreamAsync(ct))
            await using (var local = File.Create(tempPath))
            {
                var buffer = new byte[128 * 1024];
                var sw = Stopwatch.StartNew();
                long transferred = 0;
                long lastNotifyMs = 0;

                int read;
                while ((read = await remote.ReadAsync(buffer, ct)) > 0)
                {
                    await local.WriteAsync(buffer.AsMemory(0, read), ct);
                    transferred += read;
                    if (sw.ElapsedMilliseconds - lastNotifyMs >= 160)
                    {
                        lastNotifyMs = sw.ElapsedMilliseconds;
                        State.Transferred = transferred;
                        State.Percent = total > 0 ? Math.Min(99.5, transferred * 100.0 / total) : 0;
                        State.SpeedBytesPerSec = sw.Elapsed.TotalSeconds > 0.1 ? transferred / sw.Elapsed.TotalSeconds : 0;
                        Notify();
                    }
                }
                State.Transferred = transferred;
            }

            // Verify SHA-512 integrity before allowing installation
            if (!string.IsNullOrWhiteSpace(State.ExpectedSha512))
            {
                await using var checkStream = File.OpenRead(tempPath);
                var hash = await SHA512.HashDataAsync(checkStream, ct);
                var actual = Convert.ToBase64String(hash);
                if (!string.Equals(actual, State.ExpectedSha512, StringComparison.Ordinal))
                {
                    try { File.Delete(tempPath); } catch { }
                    throw new InvalidOperationException("安装包 SHA-512 校验不匹配，已阻止安装");
                }
            }

            File.Move(tempPath, targetPath, overwrite: true);
            State.DownloadedFilePath = targetPath;
            State.Percent = 100;
            State.SpeedBytesPerSec = 0;
            State.Status = "downloaded";
            Notify();
        }
        catch (OperationCanceledException)
        {
            try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
            State.Status = "available";
            State.Percent = 0;
            State.SpeedBytesPerSec = 0;
            State.ErrorMessage = "已取消下载";
            Notify();
        }
        catch (Exception ex)
        {
            try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
            State.Status = "error";
            State.ErrorMessage = $"下载失败：{ex.Message}";
            Notify();
        }
    }

    public void CancelDownload()
    {
        try { _downloadCts?.Cancel(); } catch { }
    }

    public void InstallAndExit(Action exitApp)
    {
        if (State.Status != "downloaded" || !File.Exists(State.DownloadedFilePath))
            throw new InvalidOperationException("安装包尚未就绪");

        State.Status = "installing";
        Notify();

        Process.Start(new ProcessStartInfo
        {
            FileName = State.DownloadedFilePath,
            Arguments = "--updated --force-run",
            UseShellExecute = true,
        });
        exitApp();
    }

    private static string MatchYml(string text, string pattern)
    {
        var m = Regex.Match(text, pattern, RegexOptions.Multiline);
        return m.Success ? m.Groups[1].Value.Trim() : "";
    }

    private static int CompareSemVer(string a, string b)
    {
        var pa = a.Split('-', '+')[0].Split('.');
        var pb = b.Split('-', '+')[0].Split('.');
        for (int i = 0; i < 3; i++)
        {
            int va = i < pa.Length && int.TryParse(pa[i], out var x) ? x : 0;
            int vb = i < pb.Length && int.TryParse(pb[i], out var y) ? y : 0;
            if (va != vb) return va.CompareTo(vb);
        }
        return 0;
    }

    public void Dispose()
    {
        _downloadCts?.Cancel();
        _downloadCts?.Dispose();
        _http.Dispose();
    }
}
