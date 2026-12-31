using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Animation.Easings;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Platform.Storage;
using Avalonia.Styling;
using BgmStudio.Models;
using BgmStudio.ViewModels;

namespace BgmStudio.Views;

public partial class MainWindow : Window
{
    private CancellationTokenSource? _updateBannerCts;
    private CancellationTokenSource? _toastCts;

    public MainWindow()
    {
        InitializeComponent();
        AddHandler(DragDrop.DropEvent, OnWindowDrop);
        AddHandler(DragDrop.DragOverEvent, OnWindowDragOver);
        DataContextChanged += OnDataContextChanged;
    }

    private void OnDataContextChanged(object? sender, EventArgs e)
    {
        if (DataContext is not MainViewModel vm) return;

        vm.PropertyChanged += OnViewModelPropertyChanged;
        vm.UpdateAvailableBanner += OnUpdateAvailableBanner;
        vm.ToastTriggered += OnToastTriggered;

        vm.PickDirectoryAsync = async title =>
        {
            var folders = await StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions
            {
                Title = title,
                AllowMultiple = false,
            });
            return folders.FirstOrDefault()?.TryGetLocalPath();
        };

        vm.PickVideoFileAsync = async () =>
        {
            var files = await StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions
            {
                Title = "选择视频文件",
                AllowMultiple = false,
                FileTypeFilter =
                [
                    new FilePickerFileType("视频文件") { Patterns = ["*.mp4", "*.mov", "*.mkv", "*.webm", "*.avi", "*.m4v"] }
                ]
            });
            return files.FirstOrDefault()?.TryGetLocalPath();
        };

        vm.CopyClipboardAsync = async text =>
        {
            if (Clipboard is not null)
                await Clipboard.SetTextAsync(text);
        };
    }

    private void OnToastTriggered(string message, bool isError)
    {
        _ = ShowToastAnimatedAsync(message, isError);
    }

    private async Task ShowToastAnimatedAsync(string message, bool isError)
    {
        if (ToastPill is null || ToastLabel is null || ToastDot is null) return;

        _toastCts?.Cancel();
        _toastCts?.Dispose();
        var cts = new CancellationTokenSource();
        _toastCts = cts;
        var ct = cts.Token;

        ToastLabel.Text = message;
        var dotKey = isError ? "DangerBrush" : "AccentBrush";
        if (this.TryFindResource(dotKey, ActualThemeVariant, out var brushObj) && brushObj is IBrush dotBrush)
            ToastDot.Fill = dotBrush;

        ToastPill.RenderTransform = new TranslateTransform(0, 26);
        ToastPill.Opacity = 0;
        ToastPill.IsVisible = true;

        var popIn = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(320),
            Easing = new BackEaseOut(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 26.0),
                        new Setter(OpacityProperty, 0.0)
                    }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 0.0),
                        new Setter(OpacityProperty, 1.0)
                    }
                }
            }
        };

        var popOut = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(220),
            Easing = new CubicEaseIn(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 0.0),
                        new Setter(OpacityProperty, 1.0)
                    }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 16.0),
                        new Setter(OpacityProperty, 0.0)
                    }
                }
            }
        };

        try
        {
            await popIn.RunAsync(ToastPill, ct);
            await Task.Delay(2600, ct);
            await popOut.RunAsync(ToastPill, ct);
            if (!ct.IsCancellationRequested)
            {
                ToastPill.IsVisible = false;
                if (DataContext is MainViewModel vm) vm.ToastVisible = false;
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"Toast anim error: {ex.Message}"); }
    }

    public void PreviewUpdateBanner(string version)
    {
        _ = ShowUpdateBannerAfterDelayAsync(version);
    }

    private async Task ShowUpdateBannerAfterDelayAsync(string version)
    {
        await Task.Delay(700);
        await ShowUpdateBannerAsync(version);
    }

    private void OnUpdateAvailableBanner(string version)
    {
        _ = ShowUpdateBannerAsync(version);
    }

    private void OnUpdateBannerPressed(object? sender, PointerPressedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.ActiveTab = 5;
        _ = DismissUpdateBannerAsync();
    }

    private async Task ShowUpdateBannerAsync(string version)
    {
        if (UpdateBannerHost is null || UpdateBannerCard is null || UpdateCountdownBar is null || UpdateBannerTitle is null)
            return;

        _updateBannerCts?.Cancel();
        _updateBannerCts?.Dispose();
        var cts = new CancellationTokenSource();
        _updateBannerCts = cts;
        var ct = cts.Token;

        UpdateBannerTitle.Text = $"发现新版本 v{version}";
        UpdateBannerCard.RenderTransform = new TranslateTransform(0, -96);
        UpdateBannerCard.Opacity = 0;
        UpdateCountdownBar.RenderTransform = new ScaleTransform(1, 1);
        UpdateBannerHost.IsVisible = true;

        var slideIn = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(420),
            Easing = new BackEaseOut(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, -96.0),
                        new Setter(OpacityProperty, 0.0)
                    }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 0.0),
                        new Setter(OpacityProperty, 1.0)
                    }
                }
            }
        };

        var drainBar = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(4000),
            Easing = new LinearEasing(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame { Cue = new Cue(0), Setters = { new Setter(ScaleTransform.ScaleXProperty, 1.0) } },
                new KeyFrame { Cue = new Cue(1), Setters = { new Setter(ScaleTransform.ScaleXProperty, 0.0) } }
            }
        };

        try
        {
            await slideIn.RunAsync(UpdateBannerCard, ct);
            if (ct.IsCancellationRequested) return;
            await drainBar.RunAsync(UpdateCountdownBar, ct);
            if (ct.IsCancellationRequested) return;
            await RetractUpdateBannerAsync(ct);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"Update banner anim error: {ex.Message}"); }
    }

    private async Task DismissUpdateBannerAsync()
    {
        _updateBannerCts?.Cancel();
        try { await RetractUpdateBannerAsync(CancellationToken.None); } catch { }
    }

    private async Task RetractUpdateBannerAsync(CancellationToken ct)
    {
        if (UpdateBannerHost is null || UpdateBannerCard is null || !UpdateBannerHost.IsVisible) return;
        var slideOut = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(320),
            Easing = new CubicEaseIn(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, 0.0),
                        new Setter(OpacityProperty, 1.0)
                    }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters =
                    {
                        new Setter(TranslateTransform.YProperty, -96.0),
                        new Setter(OpacityProperty, 0.0)
                    }
                }
            }
        };
        await slideOut.RunAsync(UpdateBannerCard, ct);
        if (!ct.IsCancellationRequested)
            UpdateBannerHost.IsVisible = false;
    }

    private void OnViewModelPropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName != nameof(MainViewModel.ActiveTab) || DataContext is not MainViewModel vm) return;
        AnimateActiveView(vm.ActiveTab);
    }

    private void AnimateActiveView(int tab)
    {
        if (Content is not Grid root || root.Children.Count < 2 || root.Children[1] is not Grid viewport) return;
        if (tab < 0 || tab >= viewport.Children.Count) return;
        if (viewport.Children[tab] is not Visual target) return;

        var anim = new Animation
        {
            Duration = TimeSpan.FromMilliseconds(180),
            Easing = new CubicEaseOut(),
            FillMode = FillMode.Forward,
            Children =
            {
                new KeyFrame
                {
                    Cue = new Cue(0),
                    Setters =
                    {
                        new Setter(OpacityProperty, 0.0),
                        new Setter(TranslateTransform.YProperty, 8.0),
                    }
                },
                new KeyFrame
                {
                    Cue = new Cue(1),
                    Setters =
                    {
                        new Setter(OpacityProperty, 1.0),
                        new Setter(TranslateTransform.YProperty, 0.0),
                    }
                }
            }
        };
        target.RenderTransform = new TranslateTransform();
        _ = anim.RunAsync(target);
    }

    private void OnWindowDragOver(object? sender, DragEventArgs e)
    {
        e.DragEffects = e.Data.Contains(DataFormats.Files) ? DragDropEffects.Copy : DragDropEffects.None;
    }

    private async void OnWindowDrop(object? sender, DragEventArgs e)
    {
        if (DataContext is not MainViewModel vm) return;
        var files = e.Data.GetFiles()?.ToList();
        var localPath = files?.FirstOrDefault()?.TryGetLocalPath();
        if (!string.IsNullOrWhiteSpace(localPath))
        {
            await vm.HandleDropPathAsync(localPath);
        }
    }

    /// <summary>
    /// Captures all 6 views (plus dark theme) for automated Visual QA verification.
    /// </summary>
    public async Task RunVisualCaptureAsync(string outDir, Action onDone)
    {
        Directory.CreateDirectory(outDir);
        if (DataContext is not MainViewModel vm) { onDone(); return; }

        // Seed realistic preview data only when workspace has no episodes loaded yet
        if (vm.Episodes.Count == 0)
        {
            vm.Episodes.Add(new EpisodeRowViewModel(new EpisodeRowDto
            {
                Episode = "EP01_豪门反转开场",
                Status = "completed",
                Duration = 94,
                Moods = ["01_紧张悬疑", "07_冲突爆发", "12_温情收尾"],
                Tracks = ["Shadow_Pulse_Inst.wav", "Impact_Brass_Inst.wav", "Warm_Piano_Inst.wav"],
            }));
            vm.Episodes.Add(new EpisodeRowViewModel(new EpisodeRowDto
            {
                Episode = "EP02_宴会当众打脸",
                Status = "completed",
                Duration = 112,
                Moods = ["02_压迫对峙", "08_爽感反转"],
                Tracks = ["Tension_Strings.wav", "Rise_Victory.wav"],
            }));
            vm.Episodes.Add(new EpisodeRowViewModel(new EpisodeRowDto
            {
                Episode = "EP03_雨夜坦白真相",
                Status = "processing",
                Duration = 88,
                Moods = ["14_虐心委屈"],
                Tracks = ["Rain_Cello.wav"],
            }));
            vm.TotalCount = 3;
            vm.CompletedCount = 2;
            vm.PendingCount = 1;
            vm.BatchProgressPercent = 66.7;
            vm.ProgressHeadline = "EP03_雨夜坦白真相 · 智能选曲";
            vm.ProgressMeta = "2/3 集 · 剩余约 00:18";
            vm.SelectedEpisode = vm.Episodes[0];
            await Task.Delay(80);
            vm.CurrentDetail = new EpisodeDetailResult
            {
                Episode = "EP01_豪门反转开场",
                Status = "completed",
                Duration = 94,
                FreezeTail = "2:00",
                FreezeTailSeconds = 2,
                Mood = "紧张悬疑 → 冲突爆发 → 温情收尾",
                Timeline =
                [
                    new TimelineSegmentDto { Segment = 1, Start = 0, End = 32, Mood = "01_紧张悬疑", Track = "Shadow_Pulse_Inst.wav", Reason = "开场暗流涌动，语义匹配悬疑铺垫", DuckSegments = [[3, 12], [18, 28]] },
                    new TimelineSegmentDto { Segment = 2, Start = 32, End = 68, Mood = "07_冲突爆发", Track = "Impact_Brass_Inst.wav", Reason = "32s 检测到四维场景切换，情绪骤升", DuckSegments = [[35, 48], [54, 65]] },
                    new TimelineSegmentDto { Segment = 3, Start = 68, End = 92, Mood = "12_温情收尾", Track = "Warm_Piano_Inst.wav", Reason = "反转落定，柔和钢琴衔接尾声", DuckSegments = [[72, 86]] },
                ],
                Transcript =
                [
                    new TranscriptLineDto { Start = 3.2, End = 11.8, Text = "你以为今天签下这份协议，就能把林家彻底踩在脚下？" },
                    new TranscriptLineDto { Start = 18.4, End = 27.9, Text = "先别急着得意，看看大屏幕上的股权变更记录吧。" },
                    new TranscriptLineDto { Start = 35.0, End = 47.6, Text = "不可能！这份收购书早在半小时前就应该被封存了！" },
                    new TranscriptLineDto { Start = 54.1, End = 64.8, Text = "从现在开始，这座大厅里谁才是真正的主人，各位看清楚了。" },
                    new TranscriptLineDto { Start = 72.5, End = 85.4, Text = "爸，当年您受过的委屈，今天我帮您一笔一笔讨回来了。" },
                ],
                Analysis = new EpisodeAnalysisDto
                {
                    Ducking = new EpisodeDuckingDto
                    {
                        Enabled = true,
                        Db = -10,
                    },
                    SceneCandidates =
                    [
                        new SceneCandidateDto { Time = 18.5, Score = 44.0, Kind = "cut", SceneTransition = false, Reason = "同场景切镜" },
                        new SceneCandidateDto { Time = 32.0, Score = 0.89, Kind = "cut", SceneTransition = true, Reason = "景别与场景切换", Used = true, Required = true },
                        new SceneCandidateDto { Time = 68.0, Score = 0.81, Kind = "black", SceneTransition = true, Reason = "黑场转场", Used = true, Required = true },
                    ]
                }
            };
            vm.IsPlayingMedia = true;
            vm.PlayheadSeconds = 41.5;
        }

        var shots = new (string file, int tab, bool dark)[]
        {
            ("01-desk-light.png", 0, false),
            ("02-webai-light.png", 1, false),
            ("03-timeline-light.png", 2, false),
            ("04-script-light.png", 3, false),
            ("05-settings-light.png", 4, false),
            ("06-about-light.png", 5, false),
            ("07-desk-dark.png", 0, true),
            ("08-timeline-dark.png", 2, true),
            ("09-webai-dark.png", 1, true),
        };

        foreach (var (file, tab, dark) in shots)
        {
            vm.IsDarkTheme = dark;
            vm.ActiveTab = tab;
            await Task.Delay(320);

            var pixelSize = new PixelSize(Math.Max(1, (int)Bounds.Width), Math.Max(1, (int)Bounds.Height));
            using var rtb = new RenderTargetBitmap(pixelSize, new Vector(96, 96));
            rtb.Render(this);
            rtb.Save(Path.Combine(outDir, file));
        }

        // Capture frosted-glass Update Banner (mid-countdown) + Toast pill on Light & Dark
        vm.IsDarkTheme = false;
        vm.ActiveTab = 1;
        _ = ShowUpdateBannerAsync("0.5.7");
        _ = ShowToastAnimatedAsync("已复制到剪贴板", false);
        await Task.Delay(1800);
        {
            var pixelSize = new PixelSize(Math.Max(1, (int)Bounds.Width), Math.Max(1, (int)Bounds.Height));
            using var rtb = new RenderTargetBitmap(pixelSize, new Vector(96, 96));
            rtb.Render(this);
            rtb.Save(Path.Combine(outDir, "10-banners-light.png"));
        }

        vm.IsDarkTheme = true;
        _ = ShowUpdateBannerAsync("0.5.7");
        _ = ShowToastAnimatedAsync("发现异常，请检查日志", true);
        await Task.Delay(1800);
        {
            var pixelSize = new PixelSize(Math.Max(1, (int)Bounds.Width), Math.Max(1, (int)Bounds.Height));
            using var rtb = new RenderTargetBitmap(pixelSize, new Vector(96, 96));
            rtb.Render(this);
            rtb.Save(Path.Combine(outDir, "11-banners-dark.png"));
        }

        vm.IsDarkTheme = false;
        onDone();
    }
}
