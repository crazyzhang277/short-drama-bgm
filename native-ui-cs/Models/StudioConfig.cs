using System;
using System.IO;
using System.Text.Json.Serialization;

namespace BgmStudio.Models;

public sealed class StudioConfig
{
    [JsonPropertyName("videos")] public string Videos { get; set; } = "";
    [JsonPropertyName("music")] public string Music { get; set; } = "";
    [JsonPropertyName("output")] public string Output { get; set; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
        "自动配 BGM Studio",
        "output");
    [JsonPropertyName("transcripts")] public string Transcripts { get; set; } = "";
    [JsonPropertyName("language")] public string Language { get; set; } = "auto";
    [JsonPropertyName("transcribe")] public bool Transcribe { get; set; } = true;
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("autoDuck")] public bool AutoDuck { get; set; } = false;
    [JsonPropertyName("strictInstrumental")] public bool StrictInstrumental { get; set; } = true;
    [JsonPropertyName("useSemanticModel")] public bool UseSemanticModel { get; set; } = true;
    [JsonPropertyName("adaptiveLoudness")] public bool AdaptiveLoudness { get; set; } = true;
    [JsonPropertyName("smartCueIn")] public bool SmartCueIn { get; set; } = true;
    [JsonPropertyName("planningMode")] public string PlanningMode { get; set; } = "auto";
    [JsonPropertyName("preflightEnabled")] public bool PreflightEnabled { get; set; } = true;
    [JsonPropertyName("scenePriority")] public bool ScenePriority { get; set; } = true;
    [JsonPropertyName("duckDb")] public double DuckDb { get; set; } = -10;
    [JsonPropertyName("bgmVolumeDb")] public double BgmVolumeDb { get; set; } = 0;
    [JsonPropertyName("outputVideoPattern")] public string OutputVideoPattern { get; set; } = "{name}";
    [JsonPropertyName("fadeIn")] public double FadeIn { get; set; } = 2;
    [JsonPropertyName("fadeOut")] public double FadeOut { get; set; } = 2;
    [JsonPropertyName("freezeTail")] public string FreezeTail { get; set; } = "0:00";
    [JsonPropertyName("transitionFadeEnabled")] public bool TransitionFadeEnabled { get; set; } = true;
    [JsonPropertyName("transitionFadeDuration")] public double TransitionFadeDuration { get; set; } = 0.8;
    [JsonPropertyName("skipCompleted")] public bool SkipCompleted { get; set; } = true;
    [JsonPropertyName("minTracksPerEpisode")] public int MinTracksPerEpisode { get; set; } = 1;
    [JsonPropertyName("maxTracksPerEpisode")] public int MaxTracksPerEpisode { get; set; } = 3;
    [JsonPropertyName("outputAudio")] public bool OutputAudio { get; set; } = false;
    [JsonPropertyName("outputVideo")] public bool OutputVideo { get; set; } = true;
    [JsonPropertyName("outputTimeline")] public bool OutputTimeline { get; set; } = false;
    [JsonPropertyName("outputTranscript")] public bool OutputTranscript { get; set; } = false;
    [JsonPropertyName("overwrite")] public bool Overwrite { get; set; } = false;
    [JsonPropertyName("theme")] public string Theme { get; set; } = "light";
    [JsonPropertyName("configSchemaVersion")] public int ConfigSchemaVersion { get; set; } = 3;
}

public sealed class UpdateState
{
    public string Status { get; set; } = "idle"; // idle, checking, available, not-available, downloading, downloaded, installing, error
    public string CurrentVersion { get; set; } = "0.5.7";
    public string LatestVersion { get; set; } = "";
    public string DownloadUrl { get; set; } = "";
    public string ExpectedSha512 { get; set; } = "";
    public string ReleaseDate { get; set; } = "";
    public string ReleaseNotes { get; set; } = "";
    public long SizeBytes { get; set; }
    public double Percent { get; set; }
    public long Transferred { get; set; }
    public double SpeedBytesPerSec { get; set; }
    public string DownloadedFilePath { get; set; } = "";
    public string ErrorMessage { get; set; } = "";
}
