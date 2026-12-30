using System;
using System.IO;
using System.Linq;
using CommunityToolkit.Mvvm.ComponentModel;
using BgmStudio.Models;

namespace BgmStudio.ViewModels;

public sealed partial class EpisodeRowViewModel : ObservableObject
{
    public EpisodeRowDto Raw { get; }
    public string Episode => Raw.Episode;
    public string VideoPath => Raw.VideoPath;
    public string Status => Raw.Status;
    public string Error => Raw.Error;
    public string OutputPath => Raw.OutputPath;
    public string FinalVideoPath => Raw.FinalVideoPath;

    public string StatusLabel => Raw.Status switch
    {
        "completed" => "已完成",
        "processing" => "配乐中",
        "checking" => "检测中",
        "skipped" => "已跳过",
        "failed" => "失败",
        "interrupted" => "中断",
        _ => "待处理",
    };

    public string StatusTone => Raw.Status switch
    {
        "completed" => "success",
        "processing" or "checking" => "accent",
        "failed" => "danger",
        "interrupted" => "warning",
        _ => "muted",
    };

    public bool IsToneSuccess => StatusTone == "success";
    public bool IsToneAccent => StatusTone == "accent";
    public bool IsToneWarning => StatusTone == "warning";
    public bool IsToneDanger => StatusTone == "danger";

    public string DurationText => Raw.Duration is double d && d > 0
        ? TimeSpan.FromSeconds(d).ToString(@"mm\:ss")
        : "—";

    public string MoodSummary
    {
        get
        {
            if (Raw.Moods is { Count: > 0 })
                return string.Join(" → ", Raw.Moods.Select(ShortenMood).Take(4));
            if (!string.IsNullOrWhiteSpace(Raw.Mood))
                return ShortenMood(Raw.Mood);
            return "—";
        }
    }

    public string TrackSummary => Raw.Tracks is { Count: > 0 }
        ? $"{Raw.Tracks.Count} 首 · {Path.GetFileNameWithoutExtension(Raw.Tracks[0])}"
        : (Raw.TrackCount is int c && c > 0 ? $"{c} 首" : "—");

    public bool CanOpenVideo => !string.IsNullOrWhiteSpace(Raw.FinalVideoPath) && File.Exists(Raw.FinalVideoPath);
    public bool CanReview => Raw.Status is "completed" or "skipped" || CanOpenVideo;

    [ObservableProperty] private bool _isSelected;

    public EpisodeRowViewModel(EpisodeRowDto raw)
    {
        Raw = raw;
    }

    private static string ShortenMood(string mood)
    {
        var idx = mood.IndexOf('_');
        return idx > 0 && idx < mood.Length - 1 ? mood[(idx + 1)..] : mood;
    }
}
