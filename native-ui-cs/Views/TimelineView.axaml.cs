using System;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Animation.Easings;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Media;
using Avalonia.Styling;
using BgmStudio.Models;
using BgmStudio.ViewModels;

namespace BgmStudio.Views;

public partial class TimelineView : UserControl
{
    private MainViewModel? _boundVm;

    public TimelineView()
    {
        InitializeComponent();

        Timeline.SeekRequested += sec =>
        {
            if (DataContext is MainViewModel vm) vm.PlayheadSeconds = sec;
            Monitor.SeekTo(sec);
        };

        Monitor.TimeChanged += sec =>
        {
            if (DataContext is MainViewModel vm) vm.PlayheadSeconds = sec;
        };

        Monitor.PlayingStateChanged += playing =>
        {
            if (DataContext is MainViewModel vm) vm.IsPlayingMedia = playing;
        };

        DataContextChanged += OnVmChanged;
        KeyDown += OnViewKeyDown;
    }

    private void OnVmChanged(object? sender, EventArgs e)
    {
        if (_boundVm is not null) _boundVm.SceneCutCrossed -= Monitor.TriggerCutFlash;
        _boundVm = DataContext as MainViewModel;
        if (_boundVm is not null) _boundVm.SceneCutCrossed += Monitor.TriggerCutFlash;
    }

    private async void OnSegmentPressed(object? sender, PointerPressedEventArgs e)
    {
        if (sender is Border border && border.DataContext is TimelineSegmentDto seg)
        {
            if (DataContext is MainViewModel vm) vm.PlayheadSeconds = seg.Start;
            Monitor.SeekTo(seg.Start);

            var bounce = new Animation
            {
                Duration = TimeSpan.FromMilliseconds(320),
                Easing = new BackEaseOut(),
                Children =
                {
                    new KeyFrame { Cue = new Cue(0.0), Setters = { new Setter(ScaleTransform.ScaleXProperty, 0.96), new Setter(ScaleTransform.ScaleYProperty, 0.96) } },
                    new KeyFrame { Cue = new Cue(0.55), Setters = { new Setter(ScaleTransform.ScaleXProperty, 1.032), new Setter(ScaleTransform.ScaleYProperty, 1.032) } },
                    new KeyFrame { Cue = new Cue(1.0), Setters = { new Setter(ScaleTransform.ScaleXProperty, 1.01), new Setter(ScaleTransform.ScaleYProperty, 1.01) } },
                }
            };
            border.RenderTransformOrigin = RelativePoint.Center;
            border.RenderTransform = new ScaleTransform(1, 1);
            try { await bounce.RunAsync(border); }
            finally { border.ClearValue(RenderTransformProperty); }
        }
    }

    private void OnViewKeyDown(object? sender, KeyEventArgs e)
    {
        if (e.Key == Key.Space)
        {
            Monitor.TogglePlayPause();
            e.Handled = true;
        }
        else if (e.Key == Key.Left)
        {
            Monitor.StepSeconds(-3);
            e.Handled = true;
        }
        else if (e.Key == Key.Right)
        {
            Monitor.StepSeconds(3);
            e.Handled = true;
        }
    }
}
