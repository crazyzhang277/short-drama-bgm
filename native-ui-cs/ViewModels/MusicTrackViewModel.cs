using System;
using System.IO;
using CommunityToolkit.Mvvm.ComponentModel;
using BgmStudio.Models;

namespace BgmStudio.ViewModels;

public sealed partial class MusicTrackViewModel : ObservableObject
{
    public MusicTrackDto Raw { get; }
    public string FilePath => Raw.File;
    public string FileName => Path.GetFileName(Raw.File);
    public string Mood => Raw.Mood;
    public bool Eligible => Raw.Eligible;
    public string Reason => Raw.Reason;
    public string DurationText => Raw.Duration is double d && d > 0
        ? TimeSpan.FromSeconds(d).ToString(@"mm\:ss")
        : "—";

    public string VerdictLabel
    {
        get
        {
            if (!Raw.Playable) return "损坏";
            if (Raw.Disabled || Raw.Status == "disabled" || Raw.Review == "vocal") return "已标禁用";
            if (Raw.Status == "confirmed" || Raw.Manual == "instrumental" || Raw.Review == "instrumental") return "已确认纯乐";
            return Raw.Status switch
            {
                "instrumental" => "纯音乐",
                "vocal" => "含人声",
                "unknown" or "uncertain" => "待复核",
                _ => Raw.Eligible ? "可用" : "拦截",
            };
        }
    }

    public string VerdictTone
    {
        get
        {
            if (!Raw.Playable || Raw.Disabled || Raw.Status is "vocal" or "disabled" || Raw.Review == "vocal") return "danger";
            if (Raw.Status is "unknown" or "uncertain" && Raw.Manual != "instrumental" && Raw.Review != "instrumental") return "warning";
            return Raw.Eligible ? "success" : "muted";
        }
    }

    public bool IsToneSuccess => VerdictTone == "success";
    public bool IsToneWarning => VerdictTone == "warning";
    public bool IsToneDanger => VerdictTone == "danger";

    [ObservableProperty] private bool _isPlaying;
    [ObservableProperty] private double _cueIn;
    [ObservableProperty] private string _intensity;

    public MusicTrackViewModel(MusicTrackDto raw)
    {
        Raw = raw;
        _cueIn = raw.CueIn ?? 0;
        _intensity = string.IsNullOrWhiteSpace(raw.Intensity) ? "medium" : raw.Intensity;
    }
}
