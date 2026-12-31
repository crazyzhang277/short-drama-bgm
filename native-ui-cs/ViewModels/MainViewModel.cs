using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Avalonia;
using Avalonia.Styling;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using BgmStudio.Models;
using BgmStudio.Services;

namespace BgmStudio.ViewModels;

public sealed partial class MainViewModel : ObservableObject
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly RpcClient _rpc;
    private readonly ConfigStore _configStore;
    private readonly UpdateService _updater;
    private readonly Action _exitApp;
    private CancellationTokenSource? _webAiDebounceCts;
    private bool _suppressWebAiDebounce;
    private bool _suppressConfigSync;
    private bool _syncingFreezeTail;
    private int _inspectSeq;
    private int _detailSeq;

    public MediaService Media { get; }
    public StudioConfig Config { get; }

    // Navigation (0..5)
    [ObservableProperty] private int _activeTab;
    [ObservableProperty] private string _activePreset = "drama";
    [ObservableProperty] private string _appVersion = "0.5.6";
    [ObservableProperty] private bool _isDarkTheme;
    [ObservableProperty] private bool _isBackendReady;
    [ObservableProperty] private bool _isBatchRunning;
    [ObservableProperty] private bool _isLibraryChecking;
    [ObservableProperty] private string _toastMessage = "";
    [ObservableProperty] private bool _toastIsError;
    [ObservableProperty] private bool _toastVisible;

    // Paths (bound directly for instant feedback)
    [ObservableProperty] private string _videosPath = "";
    [ObservableProperty] private string _musicPath = "";
    [ObservableProperty] private string _outputPath = "";
    [ObservableProperty] private string _transcriptsPath = "";

    // Switches (single source of truth)
    [ObservableProperty] private bool _transcribe = true;
    [ObservableProperty] private bool _useSemanticModel = true;
    [ObservableProperty] private bool _scenePriority = true;
    [ObservableProperty] private bool _strictInstrumental = true;
    [ObservableProperty] private bool _autoDuck = false;
    [ObservableProperty] private bool _adaptiveLoudness = true;
    [ObservableProperty] private bool _smartCueIn = true;
    [ObservableProperty] private bool _skipCompleted = true;
    [ObservableProperty] private bool _transitionFadeEnabled = true;
    [ObservableProperty] private double _transitionFadeDuration = 0.8;
    [ObservableProperty] private double _duckDb = -10;
    [ObservableProperty] private double _bgmVolumeDb = 0;
    [ObservableProperty] private string _outputVideoPattern = "{name}";
    [ObservableProperty] private double _fadeIn = 2;
    [ObservableProperty] private double _fadeOut = 2;
    [ObservableProperty] private string _freezeTail = "0:00";
    [ObservableProperty] private string _freezeTailSecondsText = "0";
    [ObservableProperty] private string _freezeTailFramesText = "00";
    [ObservableProperty] private int _minTracksPerEpisode = 1;
    [ObservableProperty] private int _maxTracksPerEpisode = 3;
    [ObservableProperty] private bool _outputAudio = false;
    [ObservableProperty] private bool _outputVideo = true;
    [ObservableProperty] private bool _outputTimeline = false;
    [ObservableProperty] private bool _outputTranscript = false;
    [ObservableProperty] private bool _overwrite;
    [ObservableProperty] private bool _showExtraOutputFiles;
    [ObservableProperty] private string _cacheSizeText = "0 KB";

    // KPI & Progress
    [ObservableProperty] private int _totalCount;
    [ObservableProperty] private int _completedCount;
    [ObservableProperty] private int _failedCount;
    [ObservableProperty] private int _pendingCount;
    [ObservableProperty] private double _batchProgressPercent;
    [ObservableProperty] private string _progressHeadline = "就绪";
    [ObservableProperty] private string _progressMeta = "";
    [ObservableProperty] private string _validationBanner = "";

    // Compact 3-model indicators
    [ObservableProperty] private bool _whisperReady;
    [ObservableProperty] private bool _vocalReady;
    [ObservableProperty] private bool _semanticReady;
    [ObservableProperty] private string _whisperMeta = "检测中";
    [ObservableProperty] private string _vocalMeta = "检测中";
    [ObservableProperty] private string _semanticMeta = "检测中";

    // Collapsible drawers in DeskView
    [ObservableProperty] private bool _showLibraryDrawer;
    [ObservableProperty] private bool _showLogsDrawer;
    [ObservableProperty] private bool _showAdvancedParams;
    [ObservableProperty] private string _librarySummary = "";

    // Queue & Selection
    public ObservableCollection<EpisodeRowViewModel> Episodes { get; } = [];
    public ObservableCollection<MusicTrackViewModel> MusicTracks { get; } = [];
    public ObservableCollection<LogEntry> Logs { get; } = [];

    [ObservableProperty] private EpisodeRowViewModel? _selectedEpisode;
    [ObservableProperty] private EpisodeDetailResult? _currentDetail;
    [ObservableProperty] private string? _activeVideoSource;
    public string? TimelineVideoSource => ActiveTab == 2 ? ActiveVideoSource : null;
    public string? ScriptVideoSource => ActiveTab == 3 ? ActiveVideoSource : null;
    [ObservableProperty] private double _playheadSeconds;
    [ObservableProperty] private double _timelineZoom = 1.0;
    [ObservableProperty] private bool _isPlayingMedia;
    [ObservableProperty] private bool _isDuckingNow;
    [ObservableProperty] private string _audioMeterText = "音乐 0 dB";
    [ObservableProperty] private string _currentMoodTag = "";
    private int _lastActiveSegIndex = -1;
    private string _notifiedUpdateVersion = "";
    public event Action? SceneCutCrossed;
    public event Action<string>? UpdateAvailableBanner;
    public event Action<string, bool>? ToastTriggered;

    // Web AI view
    [ObservableProperty] private string _webAiPrompt = "";
    [ObservableProperty] private string _webAiRawJson = "";
    [ObservableProperty] private int _webAiSavedCount;
    [ObservableProperty] private string _webAiStatus = "";
    [ObservableProperty] private string _webAiPlanFeedback = "";
    [ObservableProperty] private bool _webAiJsonHasError;
    [ObservableProperty] private bool _webAiIncludeScenes;
    [ObservableProperty] private bool _isExportingWebAi;
    [ObservableProperty] private double _webAiProgressPercent;
    [ObservableProperty] private bool _isWebAiBatchDone;
    [ObservableProperty] private bool _showWebAiQueueDrawer;
    private bool _webAiBatchInFlight;
    public string WebAiQueueButtonText => ShowWebAiQueueDrawer ? "收起队列 ▴" : "查看队列 ▾";

    public bool WebAiHasPrompt => !string.IsNullOrWhiteSpace(WebAiPrompt);
    public bool WebAiStep1Done => WebAiHasPrompt && !IsExportingWebAi;
    public bool WebAiStep1Active => !WebAiStep1Done || IsExportingWebAi;
    public bool WebAiStep2Done => WebAiSavedCount > 0 && !WebAiJsonHasError;
    public bool WebAiStep2Active => WebAiStep1Done && !WebAiStep2Done;
    public bool WebAiStep3Ready => WebAiStep2Done && !IsExportingWebAi && !IsBatchRunning;
    public bool WebAiStep3Highlight => WebAiStep3Ready || IsBatchRunning;
    public bool WebAiStep3BadgeIsDone => IsWebAiBatchDone && !IsBatchRunning;
    public bool WebAiIdleProgressVisible => !IsExportingWebAi && !IsBatchRunning;
    public bool WebAiShowLiveBatchStrip => IsBatchRunning && !IsExportingWebAi;
    public double WebAiStep3ProgressPercent => IsBatchRunning ? BatchProgressPercent : (IsWebAiBatchDone ? 100.0 : 0.0);
    public bool CanSaveWebAiJson => !IsExportingWebAi && !string.IsNullOrWhiteSpace(WebAiRawJson);
    public bool CanCopyWebAiPrompt => WebAiHasPrompt && !IsExportingWebAi;
    public bool CanResetWebAi => !IsExportingWebAi && !IsBatchRunning && (WebAiHasPrompt || WebAiSavedCount > 0 || !string.IsNullOrWhiteSpace(WebAiRawJson));
    public bool WebAiShowStep1Primary => !WebAiHasPrompt;
    public bool WebAiShowStep2Meta => !WebAiStep2Done && !WebAiJsonHasError;
    public string WebAiStep1BadgeText => WebAiStep1Done ? "✓" : "1";
    public string WebAiStep2BadgeText => WebAiStep2Done ? "✓" : "2";
    public string WebAiStep3BadgeText => WebAiStep3BadgeIsDone ? "✓" : "3";
    public string WebAiStep1ButtonText => WebAiHasPrompt ? "重新提取" : "提取剧情包";
    public string WebAiStep2ButtonText => WebAiStep2Done ? $"已保存 {WebAiSavedCount} 集" : "校验并保存";
    public string WebAiStep3ButtonText => "按 AI 方案配乐";
    public string WebAiStep1SubText => IsExportingWebAi ? "提取中…" : (WebAiStep1Done ? "已复制" : "未提取");
    public string WebAiStep2SubText => WebAiJsonHasError
        ? "格式有误"
        : (WebAiStep2Done
            ? $"已载入 {WebAiSavedCount} 集"
            : (string.IsNullOrWhiteSpace(WebAiRawJson) ? "待粘贴" : "待校验"));
    public string WebAiStep3SubText => IsBatchRunning
        ? (string.IsNullOrWhiteSpace(ProgressMeta) ? "配乐中…" : ProgressMeta.Trim())
        : (IsWebAiBatchDone
            ? "已完成"
            : (WebAiStep3Ready ? $"就绪 · {WebAiSavedCount} 集" : "待第 2 步解锁"));
    public double WebAiFlowProgressPercent => WebAiStep3Ready || IsBatchRunning || IsWebAiBatchDone ? 100.0 : (WebAiStep2Done ? 80.0 : (WebAiStep1Done ? 50.0 : 0.0));

    // Diagnostics & Updates
    [ObservableProperty] private string _diagnosticsJson = "";
    [ObservableProperty] private bool _showDiagnosticsModal;
    [ObservableProperty] private string _updateStatus = "idle";
    [ObservableProperty] private string _updateBadge = "当前已是最新";
    [ObservableProperty] private string _updateLatestVersion = "";
    [ObservableProperty] private string _updateReleaseNotes = "";
    [ObservableProperty] private double _updatePercent;
    [ObservableProperty] private string _updateProgressText = "";
    [ObservableProperty] private string _updateError = "";
    [ObservableProperty] private bool _canDownloadUpdate;
    [ObservableProperty] private bool _isDownloadingUpdate;
    [ObservableProperty] private bool _canInstallUpdate;

    // Platform hooks provided by MainWindow (native file dialogs & clipboard)
    public Func<string, Task<string?>>? PickDirectoryAsync { get; set; }
    public Func<Task<string?>>? PickVideoFileAsync { get; set; }
    public Func<string, Task>? CopyClipboardAsync { get; set; }

    public MainViewModel(
        RpcClient rpc,
        ConfigStore configStore,
        StudioConfig config,
        MediaService media,
        UpdateService updater,
        Action exitApp)
    {
        _rpc = rpc;
        _configStore = configStore;
        Config = config;
        Media = media;
        _updater = updater;
        _exitApp = exitApp;

        LoadFromConfig(config);
        _rpc.NotificationReceived += OnRpcNotification;
        _updater.StateChanged += OnUpdateStateChanged;
        Media.AuditionChanged += OnAuditionChanged;
    }

    private void LoadFromConfig(StudioConfig c)
    {
        _suppressConfigSync = true;
        try
        {
            VideosPath = c.Videos;
            MusicPath = c.Music;
            OutputPath = c.Output;
            TranscriptsPath = c.Transcripts;
            Transcribe = c.Transcribe;
            UseSemanticModel = c.UseSemanticModel;
            ScenePriority = c.ScenePriority;
            StrictInstrumental = c.StrictInstrumental;
            AutoDuck = c.AutoDuck;
            AdaptiveLoudness = c.AdaptiveLoudness;
            SmartCueIn = c.SmartCueIn;
            SkipCompleted = c.SkipCompleted;
            TransitionFadeEnabled = c.TransitionFadeEnabled;
            TransitionFadeDuration = c.TransitionFadeDuration;
            DuckDb = c.DuckDb;
            BgmVolumeDb = c.BgmVolumeDb;
            OutputVideoPattern = string.IsNullOrWhiteSpace(c.OutputVideoPattern) ? "{name}" : c.OutputVideoPattern;
            FadeIn = c.FadeIn;
            FadeOut = c.FadeOut;
            FreezeTail = c.FreezeTail;
            MinTracksPerEpisode = c.MinTracksPerEpisode;
            MaxTracksPerEpisode = c.MaxTracksPerEpisode;
            OutputAudio = c.OutputAudio;
            OutputVideo = c.OutputVideo;
            OutputTimeline = c.OutputTimeline;
            OutputTranscript = c.OutputTranscript;
            Overwrite = c.Overwrite;
            IsDarkTheme = string.Equals(c.Theme, "dark", StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            _suppressConfigSync = false;
        }
    }

    private StudioConfig SyncToConfig()
    {
        if (_suppressConfigSync) return Config;
        Config.Videos = VideosPath.Trim();
        Config.Music = MusicPath.Trim();
        Config.Output = OutputPath.Trim();
        Config.Transcripts = TranscriptsPath.Trim();
        Config.Transcribe = Transcribe;
        Config.UseSemanticModel = UseSemanticModel;
        Config.ScenePriority = ScenePriority;
        Config.StrictInstrumental = StrictInstrumental;
        Config.AutoDuck = AutoDuck;
        Config.AdaptiveLoudness = AdaptiveLoudness;
        Config.SmartCueIn = SmartCueIn;
        Config.SkipCompleted = SkipCompleted;
        Config.TransitionFadeEnabled = TransitionFadeEnabled;
        Config.TransitionFadeDuration = TransitionFadeDuration;
        Config.DuckDb = DuckDb;
        Config.BgmVolumeDb = BgmVolumeDb;
        Config.OutputVideoPattern = string.IsNullOrWhiteSpace(OutputVideoPattern) ? "{name}" : OutputVideoPattern.Trim();
        Config.FadeIn = FadeIn;
        Config.FadeOut = FadeOut;
        Config.FreezeTail = FreezeTail;
        Config.MinTracksPerEpisode = MinTracksPerEpisode;
        Config.MaxTracksPerEpisode = MaxTracksPerEpisode;
        Config.OutputAudio = OutputAudio;
        Config.OutputVideo = OutputVideo;
        Config.OutputTimeline = OutputTimeline;
        Config.OutputTranscript = OutputTranscript;
        Config.Overwrite = Overwrite;
        Config.Theme = IsDarkTheme ? "dark" : "light";
        _configStore.Save(Config);
        return Config;
    }

    public async Task InitializeAsync()
    {
        try
        {
            await _rpc.StartAsync();
            var info = await _rpc.CallAsync<AppInfoResult>("app:info");
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                AppVersion = string.IsNullOrWhiteSpace(info.Version) ? "0.5.6" : info.Version;
                if (string.IsNullOrWhiteSpace(OutputPath) && !string.IsNullOrWhiteSpace(info.Defaults?.Output))
                    OutputPath = info.Defaults.Output;
                IsBackendReady = true;
            });

            await Task.WhenAll(RefreshModelsAsync(), InspectBatchAsync(), RefreshWebAiPlansAsync(), RefreshCacheInfoAsync());
            _ = _updater.CheckAsync(silent: true);
        }
        catch (Exception ex)
        {
            ShowToast($"后端初始化失败：{ex.Message}", true);
        }
    }

    public bool IsPresetDrama => ActivePreset == "drama";
    public bool IsPresetFast => ActivePreset == "fast";
    public bool ShowValidationWarning => !IsBatchRunning && TotalCount == 0 && !string.IsNullOrWhiteSpace(ValidationBanner);
    public bool HasUnfinished => (PendingCount + FailedCount) > 0;
    public string QueueCountText => $"{CompletedCount} / {TotalCount} 集";

    public bool IsOutputVideoOnly => OutputVideo && !OutputAudio;
    public bool IsOutputAudioOnly => !OutputVideo && OutputAudio;
    public bool IsOutputVideoAndAudio => OutputVideo && OutputAudio;

    partial void OnOutputVideoChanged(bool value)
    {
        OnPropertyChanged(nameof(IsOutputVideoOnly));
        OnPropertyChanged(nameof(IsOutputAudioOnly));
        OnPropertyChanged(nameof(IsOutputVideoAndAudio));
        SyncToConfig();
    }

    partial void OnOutputAudioChanged(bool value)
    {
        OnPropertyChanged(nameof(IsOutputVideoOnly));
        OnPropertyChanged(nameof(IsOutputAudioOnly));
        OnPropertyChanged(nameof(IsOutputVideoAndAudio));
        SyncToConfig();
    }

    partial void OnTranscribeChanged(bool value) => SyncToConfig();
    partial void OnUseSemanticModelChanged(bool value) => SyncToConfig();
    partial void OnScenePriorityChanged(bool value) => SyncToConfig();
    partial void OnStrictInstrumentalChanged(bool value) => SyncToConfig();
    partial void OnSmartCueInChanged(bool value) => SyncToConfig();
    partial void OnTransitionFadeEnabledChanged(bool value) => SyncToConfig();
    partial void OnTransitionFadeDurationChanged(double value) => SyncToConfig();
    partial void OnDuckDbChanged(double value) => SyncToConfig();
    partial void OnBgmVolumeDbChanged(double value) => SyncToConfig();
    partial void OnOutputVideoPatternChanged(string value)
    {
        OnPropertyChanged(nameof(OutputVideoNamePreview));
        SyncToConfig();
    }

    public string OutputVideoNamePreview
    {
        get
        {
            const string sample = "21";
            var raw = (OutputVideoPattern ?? "").Trim();
            if (string.IsNullOrEmpty(raw)) raw = "{name}";
            var expanded = raw.Contains("{name}", StringComparison.Ordinal)
                ? raw.Replace("{name}", sample, StringComparison.Ordinal)
                : sample + raw;
            var invalid = Path.GetInvalidFileNameChars();
            var cleaned = new string(expanded.Where(c => Array.IndexOf(invalid, c) < 0).ToArray()).TrimEnd('.', ' ').Trim();
            if (string.IsNullOrEmpty(cleaned) || cleaned is "." or "..") cleaned = sample;
            return $"预览：{cleaned}.mp4";
        }
    }
    partial void OnFreezeTailChanged(string value)
    {
        if (!_syncingFreezeTail)
        {
            _syncingFreezeTail = true;
            try
            {
                var parts = (value ?? "").Split(':');
                var sec = parts.Length > 0 && int.TryParse(parts[0].Trim(), out var s) && s >= 0 ? Math.Min(s, 999) : 0;
                var frm = parts.Length > 1 && int.TryParse(parts[1].Trim(), out var f) && f >= 0 ? Math.Min(f, 99) : 0;
                FreezeTailSecondsText = sec.ToString();
                FreezeTailFramesText = frm.ToString("D2");
                var normalized = $"{sec}:{frm:D2}";
                if (value != normalized) FreezeTail = normalized;
            }
            finally
            {
                _syncingFreezeTail = false;
            }
        }
        SyncToConfig();
    }

    partial void OnFreezeTailSecondsTextChanged(string value)
    {
        if (_syncingFreezeTail) return;
        var filtered = FilterDigits(value, 3);
        if (filtered != value)
        {
            FreezeTailSecondsText = filtered;
            return;
        }
        ComposeFreezeTail();
    }

    partial void OnFreezeTailFramesTextChanged(string value)
    {
        if (_syncingFreezeTail) return;
        var filtered = FilterDigits(value, 2);
        if (filtered != value)
        {
            FreezeTailFramesText = filtered;
            return;
        }
        ComposeFreezeTail();
    }

    public void NormalizeFreezeTailParts()
    {
        _syncingFreezeTail = true;
        try
        {
            var sec = int.TryParse(FreezeTailSecondsText, out var s) && s >= 0 ? Math.Min(s, 999) : 0;
            var frm = int.TryParse(FreezeTailFramesText, out var f) && f >= 0 ? Math.Min(f, 99) : 0;
            FreezeTailSecondsText = sec.ToString();
            FreezeTailFramesText = frm.ToString("D2");
            FreezeTail = $"{sec}:{frm:D2}";
        }
        finally
        {
            _syncingFreezeTail = false;
        }
        SyncToConfig();
    }

    private void ComposeFreezeTail()
    {
        var sec = int.TryParse(FreezeTailSecondsText, out var s) && s >= 0 ? s : 0;
        var frm = int.TryParse(FreezeTailFramesText, out var f) && f >= 0 ? f : 0;
        _syncingFreezeTail = true;
        try
        {
            FreezeTail = $"{sec}:{frm:D2}";
        }
        finally
        {
            _syncingFreezeTail = false;
        }
    }

    private static string FilterDigits(string? input, int maxLen)
    {
        if (string.IsNullOrEmpty(input)) return "";
        return new string(input.Where(char.IsAsciiDigit).Take(maxLen).ToArray());
    }
    partial void OnMinTracksPerEpisodeChanged(int value) => SyncToConfig();
    partial void OnMaxTracksPerEpisodeChanged(int value) => SyncToConfig();
    partial void OnOutputTimelineChanged(bool value) => SyncToConfig();
    partial void OnOutputTranscriptChanged(bool value) => SyncToConfig();
    partial void OnSkipCompletedChanged(bool value) => SyncToConfig();
    partial void OnOverwriteChanged(bool value) => SyncToConfig();
    partial void OnAutoDuckChanged(bool value) => SyncToConfig();
    partial void OnFadeInChanged(double value)
    {
        FadeOut = value;
        SyncToConfig();
    }

    [RelayCommand]
    private void SetOutputMode(string mode)
    {
        switch (mode)
        {
            case "video":
                OutputVideo = true;
                OutputAudio = false;
                break;
            case "audio":
                OutputVideo = false;
                OutputAudio = true;
                break;
            case "both":
                OutputVideo = true;
                OutputAudio = true;
                break;
        }
    }

    partial void OnActiveTabChanged(int value)
    {
        OnPropertyChanged(nameof(TimelineVideoSource));
        OnPropertyChanged(nameof(ScriptVideoSource));
        if (value == 4) _ = RefreshCacheInfoAsync();
    }

    partial void OnActiveVideoSourceChanged(string? value)
    {
        OnPropertyChanged(nameof(TimelineVideoSource));
        OnPropertyChanged(nameof(ScriptVideoSource));
    }

    partial void OnCurrentDetailChanged(EpisodeDetailResult? value)
    {
        _lastActiveSegIndex = -1;
        SyncPlayheadVisualState(PlayheadSeconds, triggerFlash: false);
    }

    partial void OnPlayheadSecondsChanged(double value)
    {
        SyncPlayheadVisualState(value, triggerFlash: IsPlayingMedia);
    }

    private void SyncPlayheadVisualState(double t, bool triggerFlash)
    {
        var detail = CurrentDetail;
        if (detail is null)
        {
            IsDuckingNow = false;
            AudioMeterText = "音乐 0 dB";
            CurrentMoodTag = "";
            return;
        }

        // Active BGM segment + live bottom progress bar
        int activeIdx = -1;
        for (int i = 0; i < detail.Timeline.Count; i++)
        {
            var seg = detail.Timeline[i];
            bool hit = t >= seg.Start && (t < seg.End || (i == detail.Timeline.Count - 1 && t <= seg.End + 0.05));
            if (hit && activeIdx == -1) activeIdx = i;
        }
        if (activeIdx == -1 && detail.Timeline.Count > 0 && t <= detail.Timeline[0].Start)
            activeIdx = 0;

        for (int i = 0; i < detail.Timeline.Count; i++)
        {
            var seg = detail.Timeline[i];
            bool isOn = i == activeIdx;
            if (seg.IsActive != isOn) seg.IsActive = isOn;
            double pct = isOn && seg.End > seg.Start
                ? Math.Clamp((t - seg.Start) / (seg.End - seg.Start) * 100.0, 0, 100)
                : 0;
            if (Math.Abs(seg.Progress - pct) >= 0.15) seg.Progress = pct;
        }

        if (activeIdx >= 0 && activeIdx < detail.Timeline.Count)
        {
            CurrentMoodTag = detail.Timeline[activeIdx].DisplayMood;
            if (triggerFlash && _lastActiveSegIndex >= 0 && activeIdx != _lastActiveSegIndex)
            {
                SceneCutCrossed?.Invoke();
            }
        }
        else
        {
            CurrentMoodTag = "";
        }
        _lastActiveSegIndex = activeIdx;

        // Active dialogue line highlight in ScriptView
        foreach (var line in detail.Transcript)
        {
            bool active = t >= line.Start && t <= line.End;
            if (line.IsActive != active) line.IsActive = active;
        }

        // Live ducking meter pill
        bool ducked = false;
        double db = detail.Analysis?.Ducking?.Db ?? 0;
        if (detail.Analysis?.Ducking?.Intervals is { Count: > 0 } topIntervals)
        {
            foreach (var pair in topIntervals)
            {
                if (pair.Count >= 2 && t >= pair[0] && t <= pair[1]) { ducked = true; break; }
            }
        }
        else
        {
            foreach (var seg in detail.Timeline)
            {
                if (seg.DuckSegments is null) continue;
                foreach (var pair in seg.DuckSegments)
                {
                    if (pair.Count >= 2 && t >= pair[0] && t <= pair[1]) { ducked = true; break; }
                }
                if (ducked) break;
            }
        }

        IsDuckingNow = ducked;
        double trim = detail.Analysis?.BgmVolumeDb ?? 0;
        if (ducked)
        {
            var shownDb = db < 0 ? (int)Math.Round(Math.Abs(db)) : 10;
            AudioMeterText = $"音乐 −{shownDb} dB";
        }
        else if (Math.Abs(trim) >= 0.1)
        {
            var sign = trim > 0 ? "+" : "−";
            AudioMeterText = $"音乐 {sign}{Math.Abs(Math.Round(trim))} dB";
        }
        else
        {
            AudioMeterText = "音乐 0 dB";
        }
    }

    partial void OnActivePresetChanged(string value)
    {
        OnPropertyChanged(nameof(IsPresetDrama));
        OnPropertyChanged(nameof(IsPresetFast));
    }

    partial void OnValidationBannerChanged(string value) => OnPropertyChanged(nameof(ShowValidationWarning));
    partial void OnTotalCountChanged(int value)
    {
        OnPropertyChanged(nameof(ShowValidationWarning));
        OnPropertyChanged(nameof(QueueCountText));
    }
    partial void OnCompletedCountChanged(int value) => OnPropertyChanged(nameof(QueueCountText));
    partial void OnPendingCountChanged(int value) => OnPropertyChanged(nameof(HasUnfinished));
    partial void OnFailedCountChanged(int value) => OnPropertyChanged(nameof(HasUnfinished));
    partial void OnIsBatchRunningChanged(bool value)
    {
        OnPropertyChanged(nameof(ShowValidationWarning));
        NotifyWebAiStepStateChanged();
    }

    partial void OnIsDarkThemeChanged(bool value)
    {
        if (Application.Current is not null)
        {
            Application.Current.RequestedThemeVariant = value ? ThemeVariant.Dark : ThemeVariant.Light;
        }
        SyncToConfig();
    }

    partial void OnSelectedEpisodeChanged(EpisodeRowViewModel? value)
    {
        if (value is not null)
        {
            _ = LoadEpisodeDetailAsync(value.Episode);
        }
    }

    [RelayCommand]
    private void Navigate(string indexStr)
    {
        if (int.TryParse(indexStr, out var idx)) ActiveTab = idx;
    }

    [RelayCommand]
    private void ToggleTheme() => IsDarkTheme = !IsDarkTheme;

    [RelayCommand]
    private async Task PickVideosFolderAsync()
    {
        if (PickDirectoryAsync is null) return;
        var path = await PickDirectoryAsync("选择视频文件夹");
        if (!string.IsNullOrWhiteSpace(path))
        {
            VideosPath = path;
            SyncToConfig();
            await InspectBatchAsync();
            await RefreshWebAiPlansAsync();
        }
    }

    [RelayCommand]
    private async Task PickSingleVideoAsync()
    {
        if (PickVideoFileAsync is null) return;
        var path = await PickVideoFileAsync();
        if (!string.IsNullOrWhiteSpace(path))
        {
            VideosPath = path;
            SyncToConfig();
            await InspectBatchAsync();
            await RefreshWebAiPlansAsync();
        }
    }

    [RelayCommand]
    private async Task PickMusicFolderAsync()
    {
        if (PickDirectoryAsync is null) return;
        var path = await PickDirectoryAsync("选择 BGM 曲库文件夹");
        if (!string.IsNullOrWhiteSpace(path))
        {
            MusicPath = path;
            SyncToConfig();
            await InspectBatchAsync();
        }
    }

    [RelayCommand]
    private async Task PickOutputFolderAsync()
    {
        if (PickDirectoryAsync is null) return;
        var path = await PickDirectoryAsync("选择输出文件夹");
        if (!string.IsNullOrWhiteSpace(path))
        {
            OutputPath = path;
            SyncToConfig();
            await InspectBatchAsync();
            await RefreshWebAiPlansAsync();
        }
    }

    public async Task HandleDropPathAsync(string path, string? targetKey = null)
    {
        if (!IsBackendReady || string.IsNullOrWhiteSpace(path)) return;
        try
        {
            var res = await _rpc.CallAsync<ResolveImportResult>("paths:import", new { path, key = targetKey ?? "" });
            switch (res.Key)
            {
                case "videos": VideosPath = res.Path; break;
                case "music": MusicPath = res.Path; break;
                case "output": OutputPath = res.Path; break;
                case "transcripts": TranscriptsPath = res.Path; break;
            }
            SyncToConfig();
            await InspectBatchAsync();
            await RefreshWebAiPlansAsync();
            ShowToast($"已载入：{Path.GetFileName(res.Path)}");
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    public async Task InspectBatchAsync()
    {
        if (!IsBackendReady) return;
        var seq = Interlocked.Increment(ref _inspectSeq);
        var cfg = SyncToConfig();
        try
        {
            var result = await _rpc.CallAsync<BatchInspectResult>("batch:inspect", cfg);
            if (seq != Volatile.Read(ref _inspectSeq)) return;
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                if (seq != Volatile.Read(ref _inspectSeq)) return;
                var prevEp = SelectedEpisode?.Episode;
                Episodes.Clear();
                foreach (var row in result.Rows) Episodes.Add(new EpisodeRowViewModel(row));

                TotalCount = result.Rows.Count;
                CompletedCount = result.Rows.Count(r => r.Status is "completed" or "skipped");
                FailedCount = result.Rows.Count(r => r.Status is "failed" or "interrupted");
                PendingCount = Math.Max(0, TotalCount - CompletedCount - FailedCount);
                IsBatchRunning = result.Active;
                ValidationBanner = !string.IsNullOrWhiteSpace(result.ValidationError)
                    ? result.ValidationError
                    : (result.Warning ?? "");

                if (TotalCount > 0 && !IsBatchRunning)
                {
                    BatchProgressPercent = Math.Round(CompletedCount * 100.0 / TotalCount, 1);
                    ProgressHeadline = CompletedCount == TotalCount ? "全部已完成" : $"已完成 {CompletedCount} / {TotalCount} 集";
                }
                else if (TotalCount == 0 && !IsBatchRunning)
                {
                    BatchProgressPercent = 0;
                    ProgressHeadline = "就绪";
                }

                if (!string.IsNullOrEmpty(prevEp))
                    SelectedEpisode = Episodes.FirstOrDefault(e => e.Episode == prevEp) ?? Episodes.FirstOrDefault();
                else if (SelectedEpisode is null && Episodes.Count > 0)
                    SelectedEpisode = Episodes.FirstOrDefault(e => e.CanReview) ?? Episodes[0];
            });
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    public async Task RefreshModelsAsync()
    {
        if (!IsBackendReady) return;
        try
        {
            var res = await _rpc.CallAsync<ModelsStatusResult>("models:status", SyncToConfig());
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                WhisperReady = res.Whisper?.Exists == true;
                WhisperMeta = WhisperReady ? $"{FmtMb(res.Whisper!.SizeBytes)}" : "缺失";

                VocalReady = res.Vocal?.Available == true;
                VocalMeta = VocalReady ? (res.Vocal!.Engine == "rmvpe+silero" ? "RMVPE+VAD" : "YAMNet") : "未就绪";

                SemanticReady = res.Semantic?.Available == true;
                SemanticMeta = SemanticReady ? $"{FmtMb(res.Semantic!.SizeBytes)}" : "规则兜底";
            });
        }
        catch { /* ignore */ }
    }

    [RelayCommand]
    private async Task StartBatchAsync(string? mode)
    {
        if (!IsBackendReady || IsBatchRunning) return;
        var cfg = SyncToConfig();
        var runMode = string.IsNullOrWhiteSpace(mode) ? "all" : mode;
        var payload = new Dictionary<string, object?>
        {
            ["videos"] = cfg.Videos,
            ["music"] = cfg.Music,
            ["output"] = cfg.Output,
            ["transcripts"] = cfg.Transcripts,
            ["transcribe"] = cfg.Transcribe,
            ["useSemanticModel"] = cfg.UseSemanticModel,
            ["scenePriority"] = cfg.ScenePriority,
            ["strictInstrumental"] = cfg.StrictInstrumental,
            ["autoDuck"] = cfg.AutoDuck,
            ["adaptiveLoudness"] = cfg.AdaptiveLoudness,
            ["smartCueIn"] = cfg.SmartCueIn,
            ["planningMode"] = runMode == "web-ai" ? "web-ai" : "auto",
            ["skipCompleted"] = runMode == "web-ai" ? false : (runMode == "all" ? cfg.SkipCompleted : true),
            ["transitionFadeEnabled"] = cfg.TransitionFadeEnabled,
            ["transitionFadeDuration"] = cfg.TransitionFadeDuration,
            ["duckDb"] = cfg.DuckDb,
            ["bgmVolumeDb"] = cfg.BgmVolumeDb,
            ["outputVideoPattern"] = cfg.OutputVideoPattern,
            ["fadeIn"] = cfg.FadeIn,
            ["fadeOut"] = cfg.FadeOut,
            ["freezeTail"] = cfg.FreezeTail,
            ["minTracksPerEpisode"] = cfg.MinTracksPerEpisode,
            ["maxTracksPerEpisode"] = cfg.MaxTracksPerEpisode,
            ["outputAudio"] = cfg.OutputAudio,
            ["outputVideo"] = cfg.OutputVideo,
            ["outputTimeline"] = cfg.OutputTimeline,
            ["outputTranscript"] = cfg.OutputTranscript,
            ["overwrite"] = cfg.Overwrite,
            ["runMode"] = runMode == "web-ai" ? "all" : runMode,
        };

        try
        {
            _webAiBatchInFlight = runMode == "web-ai";
            IsWebAiBatchDone = false;
            BatchProgressPercent = 0;
            ProgressMeta = "";
            IsBatchRunning = true;
            Logs.Clear();
            ProgressHeadline = "启动中…";
            await _rpc.CallRawAsync("batch:start", payload);
        }
        catch (Exception ex)
        {
            _webAiBatchInFlight = false;
            IsBatchRunning = false;
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private async Task StopBatchAsync()
    {
        if (!IsBackendReady) return;
        try
        {
            await _rpc.CallRawAsync("batch:stop");
            ProgressHeadline = "正在停止…";
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private async Task RerunEpisodeAsync(EpisodeRowViewModel? row)
    {
        if (row is null || !IsBackendReady || IsBatchRunning) return;
        var cfg = SyncToConfig();
        try
        {
            IsBatchRunning = true;
            Logs.Clear();
            ProgressHeadline = "启动中…";
            await _rpc.CallRawAsync("batch:start", new
            {
                videos = cfg.Videos,
                music = cfg.Music,
                output = cfg.Output,
                transcripts = cfg.Transcripts,
                transcribe = cfg.Transcribe,
                useSemanticModel = cfg.UseSemanticModel,
                scenePriority = cfg.ScenePriority,
                strictInstrumental = cfg.StrictInstrumental,
                autoDuck = cfg.AutoDuck,
                adaptiveLoudness = cfg.AdaptiveLoudness,
                smartCueIn = cfg.SmartCueIn,
                planningMode = "auto",
                skipCompleted = false,
                overwrite = true,
                transitionFadeEnabled = cfg.TransitionFadeEnabled,
                transitionFadeDuration = cfg.TransitionFadeDuration,
                duckDb = cfg.DuckDb,
                bgmVolumeDb = cfg.BgmVolumeDb,
                outputVideoPattern = cfg.OutputVideoPattern,
                fadeIn = cfg.FadeIn,
                fadeOut = cfg.FadeOut,
                freezeTail = cfg.FreezeTail,
                minTracksPerEpisode = cfg.MinTracksPerEpisode,
                maxTracksPerEpisode = cfg.MaxTracksPerEpisode,
                outputAudio = cfg.OutputAudio,
                outputVideo = cfg.OutputVideo,
                outputTimeline = cfg.OutputTimeline,
                outputTranscript = cfg.OutputTranscript,
                runMode = "episode",
                episodeVideoPath = row.VideoPath,
            });
        }
        catch (Exception ex)
        {
            IsBatchRunning = false;
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private async Task OpenEpisodeInTimelineAsync(EpisodeRowViewModel? row)
    {
        if (row is null) return;
        SelectedEpisode = row;
        await LoadEpisodeDetailAsync(row.Episode);
        ActiveTab = 2;
    }

    [RelayCommand]
    private void RevealInExplorer(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return;
        try
        {
            if (File.Exists(path))
                Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true });
            else if (Directory.Exists(path))
                Process.Start(new ProcessStartInfo("explorer.exe", $"\"{path}\"") { UseShellExecute = true });
        }
        catch { /* ignore */ }
    }

    [RelayCommand]
    private void OpenOutputFolder() => RevealInExplorer(OutputPath);

    [RelayCommand]
    private async Task CheckMusicLibraryAsync(string? analyzeFlag)
    {
        if (!IsBackendReady || IsLibraryChecking) return;
        var analyze = string.Equals(analyzeFlag, "true", StringComparison.OrdinalIgnoreCase);
        var cfg = SyncToConfig();
        ShowLibraryDrawer = true;
        IsLibraryChecking = true;
        LibrarySummary = analyze ? "正在进行通用人声波形筛查…" : "正在扫描曲库…";
        try
        {
            var res = await _rpc.CallAsync<MusicLibraryResult>("music:check", new
            {
                music = cfg.Music,
                strictInstrumental = cfg.StrictInstrumental,
                analyzeVocals = analyze,
            });
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                MusicTracks.Clear();
                foreach (var f in res.Files) MusicTracks.Add(new MusicTrackViewModel(f));
                LibrarySummary = $"可用纯乐 {res.Usable} / 共 {res.Total} 首";
            });
        }
        catch (Exception ex)
        {
            LibrarySummary = "";
            ShowToast(ex.Message, true);
        }
        finally
        {
            IsLibraryChecking = false;
        }
    }

    [RelayCommand]
    private async Task StopLibraryCheckAsync()
    {
        if (!IsBackendReady) return;
        try { await _rpc.CallRawAsync("music:stop"); } catch { }
    }

    [RelayCommand]
    private void AuditionTrack(MusicTrackViewModel? track)
    {
        if (track is null) return;
        Media.ToggleAudition(track.FilePath);
    }

    [RelayCommand]
    private async Task ConfirmTrackInstrumentalAsync(MusicTrackViewModel? track) => await ReviewTrackAsync(track, "confirm");

    [RelayCommand]
    private async Task MarkTrackVocalAsync(MusicTrackViewModel? track) => await ReviewTrackAsync(track, "disable");

    private async Task ReviewTrackAsync(MusicTrackViewModel? track, string action)
    {
        if (track is null || !IsBackendReady) return;
        try
        {
            await _rpc.CallRawAsync("music:review", new { music = MusicPath, file = track.FilePath, action });
            await CheckMusicLibraryAsync("false");
            ShowToast(action == "confirm" ? "已标为纯音乐" : "已禁用（标为含人声）");
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    public async Task LoadEpisodeDetailAsync(string episode)
    {
        if (!IsBackendReady || string.IsNullOrWhiteSpace(OutputPath) || string.IsNullOrWhiteSpace(episode)) return;
        var seq = Interlocked.Increment(ref _detailSeq);
        try
        {
            var detail = await _rpc.CallAsync<EpisodeDetailResult>("episode:detail", new { output = OutputPath, episode, outputVideoPattern = OutputVideoPattern });
            if (seq != Volatile.Read(ref _detailSeq)) return;
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                if (seq != Volatile.Read(ref _detailSeq)) return;
                // Preserve already-populated detail when disk has no generated artifacts for a preview episode
                if (detail.Duration <= 0 && detail.Timeline.Count == 0 && CurrentDetail?.Episode == episode && CurrentDetail.Duration > 0)
                    return;
                CurrentDetail = detail;
                PlayheadSeconds = 0;
                ActiveVideoSource = detail.FinalVideoExists
                    ? detail.FinalVideoPath
                    : SelectedEpisode?.VideoPath;
            });
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"LoadEpisodeDetailAsync({episode}) failed: {ex.Message}");
        }
    }

    partial void OnBatchProgressPercentChanged(double value) => OnPropertyChanged(nameof(WebAiStep3ProgressPercent));
    partial void OnProgressMetaChanged(string value) => OnPropertyChanged(nameof(WebAiStep3SubText));
    partial void OnIsWebAiBatchDoneChanged(bool value) => NotifyWebAiStepStateChanged();
    partial void OnShowWebAiQueueDrawerChanged(bool value) => OnPropertyChanged(nameof(WebAiQueueButtonText));

    private void NotifyWebAiStepStateChanged()
    {
        OnPropertyChanged(nameof(WebAiHasPrompt));
        OnPropertyChanged(nameof(WebAiStep1Done));
        OnPropertyChanged(nameof(WebAiStep1Active));
        OnPropertyChanged(nameof(WebAiStep2Done));
        OnPropertyChanged(nameof(WebAiStep2Active));
        OnPropertyChanged(nameof(WebAiStep3Ready));
        OnPropertyChanged(nameof(WebAiStep3Highlight));
        OnPropertyChanged(nameof(WebAiStep3BadgeIsDone));
        OnPropertyChanged(nameof(WebAiIdleProgressVisible));
        OnPropertyChanged(nameof(WebAiShowLiveBatchStrip));
        OnPropertyChanged(nameof(WebAiStep3ProgressPercent));
        OnPropertyChanged(nameof(CanSaveWebAiJson));
        OnPropertyChanged(nameof(CanCopyWebAiPrompt));
        OnPropertyChanged(nameof(CanResetWebAi));
        OnPropertyChanged(nameof(WebAiShowStep1Primary));
        OnPropertyChanged(nameof(WebAiShowStep2Meta));
        OnPropertyChanged(nameof(WebAiStep1BadgeText));
        OnPropertyChanged(nameof(WebAiStep2BadgeText));
        OnPropertyChanged(nameof(WebAiStep3BadgeText));
        OnPropertyChanged(nameof(WebAiStep1ButtonText));
        OnPropertyChanged(nameof(WebAiStep2ButtonText));
        OnPropertyChanged(nameof(WebAiStep3ButtonText));
        OnPropertyChanged(nameof(WebAiStep1SubText));
        OnPropertyChanged(nameof(WebAiStep2SubText));
        OnPropertyChanged(nameof(WebAiStep3SubText));
        OnPropertyChanged(nameof(WebAiFlowProgressPercent));
    }

    partial void OnWebAiPromptChanged(string value) => NotifyWebAiStepStateChanged();
    partial void OnWebAiSavedCountChanged(int value) => NotifyWebAiStepStateChanged();
    partial void OnWebAiJsonHasErrorChanged(bool value) => NotifyWebAiStepStateChanged();
    partial void OnIsExportingWebAiChanged(bool value) => NotifyWebAiStepStateChanged();

    // Web AI commands
    [RelayCommand]
    private void ToggleWebAiQueueDrawer() => ShowWebAiQueueDrawer = !ShowWebAiQueueDrawer;

    [RelayCommand]
    private Task ExportWebAiPromptAsync() => RunWebAiExportInternalAsync(transcribeMissing: false);

    [RelayCommand]
    private Task ExtractDialogueAndExportAsync() => RunWebAiExportInternalAsync(transcribeMissing: true);

    [RelayCommand]
    private async Task CopyWebAiPromptAsync()
    {
        if (CopyClipboardAsync is null || string.IsNullOrWhiteSpace(WebAiPrompt)) return;
        await CopyClipboardAsync(WebAiPrompt);
        ShowToast("已复制到剪贴板");
    }

    [RelayCommand]
    private async Task ResetWebAiFlowAsync()
    {
        WebAiPrompt = "";
        WebAiStatus = "";
        IsWebAiBatchDone = false;
        _webAiBatchInFlight = false;
        await ClearWebAiPlansAsync();
    }

    [RelayCommand]
    private async Task StopWebAiExportAsync()
    {
        if (!IsBackendReady) return;
        try { await _rpc.CallRawAsync("webai:stop"); } catch { }
    }

    private async Task RunWebAiExportInternalAsync(bool transcribeMissing)
    {
        if (!IsBackendReady || IsExportingWebAi) return;
        IsExportingWebAi = true;
        WebAiProgressPercent = 2;
        if (transcribeMissing) WebAiPrompt = "";
        try
        {
            var cfg = SyncToConfig();
            WebAiStatus = transcribeMissing
                ? "正在离线识别台词…"
                : (WebAiIncludeScenes ? "正在分析镜头转场…" : "正在生成剧情包…");
            var res = await _rpc.CallAsync<WebAiExportResult>("webai:export-prompt", new
            {
                videos = cfg.Videos,
                music = cfg.Music,
                output = cfg.Output,
                transcripts = cfg.Transcripts,
                language = cfg.Language,
                detectScenesIfMissing = WebAiIncludeScenes,
                transcribeMissing,
            });
            WebAiProgressPercent = 100;
            WebAiPrompt = res.Prompt;
            if (CopyClipboardAsync is not null && !string.IsNullOrWhiteSpace(res.Prompt))
                await CopyClipboardAsync(res.Prompt);
            WebAiStatus = res.MissingTranscripts.Count > 0
                ? $"已复制 {res.EpisodeCount} 集（{res.MissingTranscripts.Count} 集无台词）"
                : $"已复制 {res.EpisodeCount} 集";
            ShowToast("已复制到剪贴板");
            if (transcribeMissing) await InspectBatchAsync();
        }
        catch (Exception ex)
        {
            WebAiStatus = ex.Message.Contains("abort", StringComparison.OrdinalIgnoreCase) ? "已停止" : "";
            if (!ex.Message.Contains("abort", StringComparison.OrdinalIgnoreCase))
                ShowToast(ex.Message, true);
        }
        finally
        {
            IsExportingWebAi = false;
        }
    }

    partial void OnWebAiRawJsonChanged(string value)
    {
        NotifyWebAiStepStateChanged();
        if (!IsBackendReady || _suppressWebAiDebounce) return;
        _webAiDebounceCts?.Cancel();
        _webAiDebounceCts?.Dispose();
        var cts = new CancellationTokenSource();
        _webAiDebounceCts = cts;
        _ = DebouncedSyncWebAiJsonAsync(value, cts.Token);
    }

    private async Task DebouncedSyncWebAiJsonAsync(string rawText, CancellationToken ct)
    {
        try
        {
            await Task.Delay(380, ct);
            if (string.IsNullOrWhiteSpace(rawText))
            {
                await _rpc.CallRawAsync("webai:clear-plans", new { output = OutputPath }, ct);
                await Dispatcher.UIThread.InvokeAsync(() =>
                {
                    WebAiSavedCount = 0;
                    WebAiJsonHasError = false;
                    WebAiPlanFeedback = "";
                });
                return;
            }

            var res = await _rpc.CallRawAsync("webai:import-plan", new { output = OutputPath, rawText, replace = true }, ct);
            var epCount = res.TryGetProperty("episodeCount", out var ec) ? ec.GetInt32() : 0;
            var segCount = res.TryGetProperty("totalSegments", out var sc) ? sc.GetInt32() : 0;
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                WebAiSavedCount = epCount;
                WebAiJsonHasError = false;
                WebAiPlanFeedback = $"已实时同步 {epCount} 集（共 {segCount} 段），点击右上角即可整批渲染";
            });
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                WebAiJsonHasError = true;
                WebAiPlanFeedback = ex.Message;
            });
        }
    }

    [RelayCommand]
    private async Task ImportWebAiPlanAsync()
    {
        if (!IsBackendReady) return;
        _webAiDebounceCts?.Cancel();
        if (string.IsNullOrWhiteSpace(WebAiRawJson))
        {
            await ClearWebAiPlansAsync();
            return;
        }
        try
        {
            var res = await _rpc.CallRawAsync("webai:import-plan", new { output = OutputPath, rawText = WebAiRawJson, replace = true });
            var epCount = res.TryGetProperty("episodeCount", out var ec) ? ec.GetInt32() : 0;
            var segCount = res.TryGetProperty("totalSegments", out var sc) ? sc.GetInt32() : 0;
            WebAiSavedCount = epCount;
            WebAiJsonHasError = false;
            WebAiPlanFeedback = $"已保存 {epCount} 集（共 {segCount} 段），点击右上角即可整批渲染";
            ShowToast($"已保存 {epCount} 集配乐方案");
        }
        catch (Exception ex)
        {
            WebAiJsonHasError = true;
            WebAiPlanFeedback = ex.Message;
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private async Task ClearWebAiPlansAsync()
    {
        if (!IsBackendReady) return;
        _webAiDebounceCts?.Cancel();
        try
        {
            await _rpc.CallRawAsync("webai:clear-plans", new { output = OutputPath });
            WebAiRawJson = "";
            WebAiSavedCount = 0;
            WebAiJsonHasError = false;
            WebAiPlanFeedback = "";
            ShowToast("已清空网页 AI 方案");
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    public async Task RefreshWebAiPlansAsync()
    {
        if (!IsBackendReady || string.IsNullOrWhiteSpace(OutputPath)) return;
        try
        {
            var res = await _rpc.CallAsync<WebAiPlansResult>("webai:get-plans", new { output = OutputPath });
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                WebAiSavedCount = res.Count;
                WebAiJsonHasError = false;
                _suppressWebAiDebounce = true;
                try
                {
                    WebAiRawJson = res.Count > 0 ? res.FormattedJson : "";
                }
                finally
                {
                    _suppressWebAiDebounce = false;
                }
                WebAiPlanFeedback = res.Count > 0
                    ? $"已载入上次保存的 {res.Count} 集方案"
                    : "";
            });
        }
        catch { }
    }

    public async Task RefreshCacheInfoAsync()
    {
        if (!IsBackendReady || string.IsNullOrWhiteSpace(OutputPath)) return;
        try
        {
            var res = await _rpc.CallAsync<CacheInfoResult>("cache:info", new { output = OutputPath });
            await Dispatcher.UIThread.InvokeAsync(() =>
            {
                CacheSizeText = res.Bytes <= 0
                    ? "0 KB"
                    : (res.Bytes < 1024 * 1024 ? $"{Math.Max(1, res.Bytes / 1024)} KB" : $"{res.Bytes / (1024.0 * 1024.0):F1} MB");
            });
        }
        catch { }
    }

    [RelayCommand]
    private async Task ClearCacheAsync()
    {
        if (!IsBackendReady) return;
        try
        {
            await _rpc.CallRawAsync("cache:clear", new { output = OutputPath });
            CacheSizeText = "0 KB";
            ShowToast("已清理临时缓存");
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    // Diagnostics & Updates
    [RelayCommand]
    private async Task OpenDiagnosticsAsync()
    {
        if (!IsBackendReady) return;
        try
        {
            DiagnosticsJson = await _rpc.CallAsync<string>("diagnostics:preview", SyncToConfig());
            ShowDiagnosticsModal = true;
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private async Task CopyDiagnosticsAsync()
    {
        if (CopyClipboardAsync is null || string.IsNullOrWhiteSpace(DiagnosticsJson)) return;
        await CopyClipboardAsync(DiagnosticsJson);
        ShowToast("已复制诊断信息");
    }

    [RelayCommand]
    private void CloseDiagnostics() => ShowDiagnosticsModal = false;

    [RelayCommand]
    private Task CheckUpdatesAsync() => _updater.CheckAsync();

    [RelayCommand]
    private Task DownloadUpdateAsync() => _updater.DownloadAsync();

    [RelayCommand]
    private void CancelUpdateDownload() => _updater.CancelDownload();

    [RelayCommand]
    private void InstallUpdate()
    {
        if (IsBatchRunning)
        {
            ShowToast("配乐运行中，完成后再安装", true);
            return;
        }
        try
        {
            _updater.InstallAndExit(_exitApp);
        }
        catch (Exception ex)
        {
            ShowToast(ex.Message, true);
        }
    }

    [RelayCommand]
    private void OpenReleasePage()
    {
        try { Process.Start(new ProcessStartInfo(UpdateService.ReleasePageUrl) { UseShellExecute = true }); }
        catch { }
    }

    [RelayCommand]
    private void ApplyPreset(string preset)
    {
        ActivePreset = preset;
        switch (preset)
        {
            case "drama":
                Transcribe = true; UseSemanticModel = true; ScenePriority = true; StrictInstrumental = true;
                AdaptiveLoudness = true; SmartCueIn = true; DuckDb = -10; MinTracksPerEpisode = 1; MaxTracksPerEpisode = 3;
                ShowToast("已应用：短剧标准");
                break;
            case "fast":
                Transcribe = false; UseSemanticModel = false; ScenePriority = true; StrictInstrumental = true;
                AdaptiveLoudness = true; SmartCueIn = true; DuckDb = -8; MinTracksPerEpisode = 1; MaxTracksPerEpisode = 2;
                ShowToast("已应用：极速出片");
                break;
            case "review":
                Transcribe = true; UseSemanticModel = true; ScenePriority = true; StrictInstrumental = true;
                OutputVideo = false; OutputAudio = true; OutputTimeline = true; OutputTranscript = true;
                ShowToast("已应用：仅导出音轨与时间轴");
                break;
        }
        SyncToConfig();
    }

    private void OnRpcNotification(string method, JsonElement payload)
    {
        if (method != "batch:event") return;
        Dispatcher.UIThread.Post(() =>
        {
            try
            {
                var type = payload.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
                if (type == "webai-progress")
                {
                    var phase = payload.TryGetProperty("phase", out var ph) ? ph.GetString() ?? "" : "";
                    var done = payload.TryGetProperty("completed", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetInt32() : 0;
                    var total = payload.TryGetProperty("total", out var tot) && tot.ValueKind == JsonValueKind.Number ? tot.GetInt32() : 0;
                    var ep = payload.TryGetProperty("episode", out var epProp) ? epProp.GetString() ?? "" : "";
                    if (phase == "warn")
                    {
                        var errText = payload.TryGetProperty("message", out var mp) ? mp.GetString() ?? "台词识别失败" : "台词识别失败";
                        Logs.Insert(0, new LogEntry
                        {
                            At = DateTime.Now.ToString("HH:mm:ss"),
                            Level = "warn",
                            Message = string.IsNullOrEmpty(ep) ? errText : $"第 {ep} 集：{errText}"
                        });
                        while (Logs.Count > 120) Logs.RemoveAt(Logs.Count - 1);
                        return;
                    }
                    var prefix = phase == "transcribe" ? "识别台词" : phase == "scene" ? "分析转场" : "汇总中";
                    WebAiProgressPercent = total > 0 ? Math.Clamp(Math.Round(done * 100.0 / total, 1), 2, 100) : 5;
                    WebAiStatus = total > 0 ? $"{prefix} {done} / {total} 集{(string.IsNullOrEmpty(ep) ? "" : $"（第 {ep} 集）")}" : $"{prefix}…";
                    return;
                }
                if (type == "library-progress")
                {
                    if (payload.TryGetProperty("library", out var lib) && lib.ValueKind == JsonValueKind.Object)
                    {
                        var done = lib.TryGetProperty("checked", out var ch) && ch.ValueKind == JsonValueKind.Number
                            ? ch.GetInt32()
                            : (lib.TryGetProperty("completed", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetInt32() : 0);
                        var total = lib.TryGetProperty("total", out var tot) && tot.ValueKind == JsonValueKind.Number ? tot.GetInt32() : 0;
                        LibrarySummary = total > 0 ? $"筛查中 {done} / {total}" : "筛查中…";
                    }
                    return;
                }

                if (payload.TryGetProperty("message", out var msgProp) && msgProp.ValueKind == JsonValueKind.String)
                {
                    var lvl = payload.TryGetProperty("level", out var lv) ? lv.GetString() ?? "info" : "info";
                    Logs.Insert(0, new LogEntry
                    {
                        At = DateTime.Now.ToString("HH:mm:ss"),
                        Level = lvl,
                        Message = msgProp.GetString() ?? ""
                    });
                    while (Logs.Count > 120) Logs.RemoveAt(Logs.Count - 1);
                }

                if (payload.TryGetProperty("run", out var runEl) && runEl.ValueKind == JsonValueKind.Object)
                {
                    var run = runEl.Deserialize<RunSnapshot>(JsonOpts);
                    if (run is not null)
                    {
                        var sub = run.Settled < run.Total ? StageSubProgress(run.CurrentStage) : 0.0;
                        var pct = run.Total > 0
                            ? Math.Clamp(Math.Round((run.Settled + sub) * 100.0 / run.Total, 1), 0, 100)
                            : 0;
                        BatchProgressPercent = pct;
                        var stage = StageLabel(run.CurrentStage);
                        ProgressHeadline = string.IsNullOrWhiteSpace(run.CurrentEpisode)
                            ? stage
                            : $"{run.CurrentEpisode} · {stage}";
                        var eta = run.EstimatedRemainingMs is double ms && ms > 1000
                            ? $"剩余约 {TimeSpan.FromMilliseconds(ms):mm\\:ss}"
                            : "";
                        ProgressMeta = $"{run.Settled}/{run.Total} 集 {(string.IsNullOrEmpty(eta) ? "" : "· " + eta)}";
                    }
                }

                if (type is "finished" or "stopped" or "error")
                {
                    var wasWebAi = _webAiBatchInFlight;
                    _webAiBatchInFlight = false;
                    IsBatchRunning = false;
                    if (type == "finished")
                    {
                        if (TotalCount > 0) BatchProgressPercent = 100;
                        if (wasWebAi) IsWebAiBatchDone = true;
                        ShowToast("批次已完成");
                    }
                    else if (type == "stopped") ShowToast("已停止");
                    else if (type == "error") ShowToast("运行异常，请看日志", true);
                    _ = InspectBatchAsync();
                }
                else if (type == "progress")
                {
                    var status = payload.TryGetProperty("status", out var s) ? s.GetString() ?? "" : "";
                    if (status is "completed" or "failed" or "skipped") _ = InspectBatchAsync();
                }
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"OnRpcNotification error: {ex.Message}");
            }
        });
    }

    private void OnUpdateStateChanged(UpdateState s)
    {
        Dispatcher.UIThread.Post(() =>
        {
            UpdateStatus = s.Status;
            UpdateLatestVersion = s.LatestVersion;
            UpdateReleaseNotes = s.ReleaseNotes;
            UpdatePercent = s.Percent;
            UpdateError = s.ErrorMessage;
            CanDownloadUpdate = s.Status is "available" or "error" && !string.IsNullOrWhiteSpace(s.DownloadUrl);
            IsDownloadingUpdate = s.Status == "downloading";
            CanInstallUpdate = s.Status == "downloaded";

            UpdateBadge = s.Status switch
            {
                "checking" => "检查中…",
                "available" => $"发现新版本 v{s.LatestVersion}",
                "not-available" => "已是最新版本",
                "downloading" => $"下载中 {s.Percent:F0}%",
                "downloaded" => $"v{s.LatestVersion} 已就绪",
                "installing" => "正在启动安装…",
                "error" => "更新失败",
                _ => $"v{AppVersion}",
            };

            UpdateProgressText = s.Status == "downloading"
                ? $"{FmtMb(s.Transferred)} / {FmtMb(s.SizeBytes)} · {FmtMb((long)s.SpeedBytesPerSec)}/s"
                : s.Status == "downloaded" ? "校验通过，点击即可平滑升级" : "";

            if (s.Status == "available"
                && !string.IsNullOrWhiteSpace(s.LatestVersion)
                && !string.Equals(_notifiedUpdateVersion, s.LatestVersion, StringComparison.OrdinalIgnoreCase))
            {
                _notifiedUpdateVersion = s.LatestVersion;
                UpdateAvailableBanner?.Invoke(s.LatestVersion);
            }
        });
    }

    private void OnAuditionChanged(string? playingPath)
    {
        Dispatcher.UIThread.Post(() =>
        {
            foreach (var item in MusicTracks)
            {
                item.IsPlaying = string.Equals(item.FilePath, playingPath, StringComparison.OrdinalIgnoreCase);
            }
        });
    }

    public void ShowToast(string message, bool isError = false)
    {
        Dispatcher.UIThread.Post(() =>
        {
            ToastMessage = message;
            ToastIsError = isError;
            ToastVisible = true;
            ToastTriggered?.Invoke(message, isError);
        });
    }

    private static double StageSubProgress(string? stage) => stage switch
    {
        "probing" => 0.08,
        "transcribing" => 0.28,
        "detecting-scenes" or "analyzing" => 0.50,
        "planning" or "selecting" => 0.65,
        "rendering-audio" => 0.78,
        "rendering-video" or "rendering" => 0.90,
        "saving" => 0.96,
        "completed" => 1.0,
        _ => 0.0,
    };

    private static string StageLabel(string? stage) => stage switch
    {
        "scanning" => "扫描素材",
        "scanned" => "准备配乐",
        "checking-library" => "检查曲库",
        "analyzing-vocals" => "纯音乐筛查",
        "probing" => "解析视频",
        "transcribing" => "语音转录",
        "detecting-scenes" or "analyzing" => "镜头与转场分析",
        "planning" or "selecting" => "智能选曲",
        "rendering-audio" => "混音合成",
        "rendering-video" or "rendering" => "合成成片",
        "saving" => "写入结果",
        "completed" => "本集完成",
        "stopping" => "正在停止",
        "finished" => "已完成",
        _ => "处理中",
    };

    private static string FmtMb(long bytes) => bytes <= 0 ? "0 MB" : $"{bytes / (1024.0 * 1024.0):F1} MB";
}
