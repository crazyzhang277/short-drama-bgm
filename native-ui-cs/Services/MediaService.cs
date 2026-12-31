using System;
using System.IO;
using LibVLCSharp.Shared;

namespace BgmStudio.Services;

public sealed class MediaService : IDisposable
{
    private readonly object _lock = new();
    private LibVLC? _libVlc;
    private MediaPlayer? _auditionPlayer;
    private Media? _auditionMedia;
    private bool _initAttempted;

    public bool IsAvailable => EnsureLibVlc() is not null;
    public string? CurrentAuditionPath { get; private set; }
    public event Action<string?>? AuditionChanged;

    public LibVLC? EnsureLibVlc()
    {
        if (_libVlc is not null) return _libVlc;
        lock (_lock)
        {
            if (_libVlc is not null) return _libVlc;
            if (_initAttempted) return null;
            _initAttempted = true;
            try
            {
                Core.Initialize();
                _libVlc = new LibVLC("--no-osd", "--quiet", "--no-video-title-show");
                return _libVlc;
            }
            catch
            {
                return null;
            }
        }
    }

    public void ToggleAudition(string filePath)
    {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return;
        if (string.Equals(CurrentAuditionPath, filePath, StringComparison.OrdinalIgnoreCase))
        {
            StopAudition();
            return;
        }

        var vlc = EnsureLibVlc();
        if (vlc is null) return;

        StopAudition();
        if (_auditionPlayer is null)
        {
            _auditionPlayer = new MediaPlayer(vlc);
            _auditionPlayer.EndReached += (_, _) =>
            {
                CurrentAuditionPath = null;
                AuditionChanged?.Invoke(null);
            };
        }
        _auditionMedia = new Media(vlc, new Uri(filePath));
        CurrentAuditionPath = filePath;
        _auditionPlayer.Play(_auditionMedia);
        AuditionChanged?.Invoke(filePath);
    }

    public void StopAudition()
    {
        try
        {
            _auditionPlayer?.Stop();
            _auditionMedia?.Dispose();
            _auditionMedia = null;
        }
        catch { /* ignore */ }

        if (CurrentAuditionPath is not null)
        {
            CurrentAuditionPath = null;
            AuditionChanged?.Invoke(null);
        }
    }

    public void Dispose()
    {
        StopAudition();
        try { _auditionPlayer?.Dispose(); } catch { }
        try { _libVlc?.Dispose(); } catch { }
    }
}
