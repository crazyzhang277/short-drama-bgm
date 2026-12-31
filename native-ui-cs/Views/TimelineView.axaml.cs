using System;
using Avalonia.Controls;
using Avalonia.Input;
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

    private void OnSegmentPressed(object? sender, PointerPressedEventArgs e)
    {
        if (sender is Border { DataContext: TimelineSegmentDto seg })
        {
            if (DataContext is MainViewModel vm) vm.PlayheadSeconds = seg.Start;
            Monitor.SeekTo(seg.Start);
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
