using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace BgmStudio.Services;

public sealed class RpcClient : IAsyncDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private Process? _process;
    private StreamWriter? _stdin;
    private CancellationTokenSource? _cts;
    private Task? _readLoopTask;
    private int _nextId;
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _pending = new();
    private readonly SemaphoreSlim _writeLock = new(1, 1);

    public event Action<string, JsonElement>? NotificationReceived;
    public event Action<string>? StderrReceived;
    public bool IsConnected => _process is { HasExited: false };

    public async Task StartAsync(CancellationToken ct = default)
    {
        if (IsConnected) return;

        var (nodeExe, bridgeScript, workingDir, resourcesDir, isPackaged) = ResolveBackendPaths();
        var psi = new ProcessStartInfo
        {
            FileName = nodeExe,
            WorkingDirectory = workingDir,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        psi.ArgumentList.Add(bridgeScript);
        psi.Environment["BGM_APP_VERSION"] = typeof(RpcClient).Assembly.GetName().Version?.ToString(3) ?? "0.5.2";
        psi.Environment["BGM_UI_RUNTIME"] = "Avalonia (.NET 9)";
        if (!string.IsNullOrEmpty(resourcesDir))
        {
            psi.Environment["BGM_RESOURCES_DIR"] = resourcesDir;
        }
        if (isPackaged)
        {
            psi.Environment["BGM_PACKAGED"] = "1";
            psi.Environment["HF_HUB_OFFLINE"] = "1";
            psi.Environment["TRANSFORMERS_OFFLINE"] = "1";
        }

        _process = Process.Start(psi) ?? throw new InvalidOperationException("无法启动本地配乐后端进程");
        _stdin = _process.StandardInput;
        _stdin.AutoFlush = true;
        _cts = new CancellationTokenSource();

        var readyTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnReady(string method, JsonElement _)
        {
            if (method == "ready") readyTcs.TrySetResult(true);
        }
        NotificationReceived += OnReady;

        _readLoopTask = Task.Run(() => ReadLoopAsync(_process.StandardOutput, _cts.Token), _cts.Token);
        _ = Task.Run(() => ReadStderrLoopAsync(_process.StandardError, _cts.Token), _cts.Token);

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            await readyTcs.Task.WaitAsync(timeoutCts.Token);
        }
        finally
        {
            NotificationReceived -= OnReady;
        }
    }

    public async Task<T> CallAsync<T>(string method, object? parameters = null, CancellationToken ct = default)
    {
        var element = await CallRawAsync(method, parameters, ct);
        if (typeof(T) == typeof(JsonElement)) return (T)(object)element;
        if (typeof(T) == typeof(string) && element.ValueKind == JsonValueKind.String)
            return (T)(object)(element.GetString() ?? "");
        return element.Deserialize<T>(JsonOpts)
            ?? throw new InvalidOperationException($"后端返回数据为空: {method}");
    }

    public async Task<JsonElement> CallRawAsync(string method, object? parameters = null, CancellationToken ct = default)
    {
        if (!IsConnected || _stdin is null)
            throw new InvalidOperationException("后端服务未连接");

        var id = Interlocked.Increment(ref _nextId);
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;

        using var reg = ct.Register(() =>
        {
            if (_pending.TryRemove(id, out var removed))
                removed.TrySetCanceled(ct);
        });

        var payload = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id,
            method,
            @params = parameters ?? new { }
        });

        await _writeLock.WaitAsync(ct);
        try
        {
            await _stdin.WriteLineAsync(payload.AsMemory(), ct);
        }
        catch
        {
            _pending.TryRemove(id, out _);
            throw;
        }
        finally
        {
            _writeLock.Release();
        }

        return await tcs.Task;
    }

    private async Task ReadLoopAsync(StreamReader reader, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var line = await reader.ReadLineAsync(ct);
                if (line is null) break;
                if (string.IsNullOrWhiteSpace(line)) continue;

                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;

                    if (root.TryGetProperty("id", out var idProp) && idProp.ValueKind == JsonValueKind.Number)
                    {
                        var id = idProp.GetInt32();
                        if (_pending.TryRemove(id, out var tcs))
                        {
                            if (root.TryGetProperty("error", out var errProp))
                            {
                                var msg = errProp.TryGetProperty("message", out var m) ? m.GetString() : "未知后端错误";
                                tcs.TrySetException(new InvalidOperationException(msg ?? "未知后端错误"));
                            }
                            else if (root.TryGetProperty("result", out var resProp))
                            {
                                tcs.TrySetResult(resProp.Clone());
                            }
                            else
                            {
                                tcs.TrySetResult(default);
                            }
                        }
                    }
                    else if (root.TryGetProperty("method", out var methodProp))
                    {
                        var method = methodProp.GetString() ?? "";
                        var p = root.TryGetProperty("params", out var paramsProp) ? paramsProp.Clone() : default;
                        NotificationReceived?.Invoke(method, p);
                    }
                }
                catch (JsonException)
                {
                    StderrReceived?.Invoke(line);
                }
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            foreach (var kv in _pending)
            {
                if (_pending.TryRemove(kv.Key, out var tcs))
                    tcs.TrySetException(new InvalidOperationException("本地后端进程已关闭"));
            }
        }
    }

    private async Task ReadStderrLoopAsync(StreamReader reader, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var line = await reader.ReadLineAsync(ct);
                if (line is null) break;
                if (!string.IsNullOrWhiteSpace(line)) StderrReceived?.Invoke(line);
            }
        }
        catch { /* ignore */ }
    }

    private static (string nodeExe, string bridgeScript, string workingDir, string resourcesDir, bool isPackaged) ResolveBackendPaths()
    {
        var baseDir = AppContext.BaseDirectory;

        // 1. Packaged layout: <appDir>/backend/desktop/backend/rpc-bridge.js + <appDir>/runtime/node/node.exe
        var packagedBridge = Path.Combine(baseDir, "backend", "desktop", "backend", "rpc-bridge.js");
        var packagedRuntime = Path.Combine(baseDir, "runtime");
        var packagedNode = Path.Combine(packagedRuntime, "node", "node.exe");
        if (File.Exists(packagedBridge))
        {
            var node = File.Exists(packagedNode) ? packagedNode : "node";
            return (node, packagedBridge, Path.Combine(baseDir, "backend"), Directory.Exists(packagedRuntime) ? packagedRuntime : "", true);
        }

        // 2. Development layout: walk up from AppContext.BaseDirectory to find repo root
        var dir = new DirectoryInfo(baseDir);
        while (dir is not null)
        {
            var devBridge = Path.Combine(dir.FullName, "desktop", "backend", "rpc-bridge.js");
            if (File.Exists(devBridge))
            {
                return ("node", devBridge, dir.FullName, "", false);
            }
            dir = dir.Parent;
        }

        // 3. Fallback current working directory
        var cwdBridge = Path.Combine(Environment.CurrentDirectory, "desktop", "backend", "rpc-bridge.js");
        if (File.Exists(cwdBridge))
        {
            return ("node", cwdBridge, Environment.CurrentDirectory, "", false);
        }

        throw new FileNotFoundException("找不到后端桥接脚本 desktop/backend/rpc-bridge.js");
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            if (IsConnected)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await CallRawAsync("shutdown", null, cts.Token);
            }
        }
        catch { /* best effort shutdown */ }

        try { _cts?.Cancel(); } catch { }
        try
        {
            if (_process is { HasExited: false })
                _process.Kill(entireProcessTree: true);
        }
        catch { }

        _process?.Dispose();
        _cts?.Dispose();
        _writeLock.Dispose();
    }
}
