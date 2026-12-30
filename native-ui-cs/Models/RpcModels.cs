using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace BgmStudio.Models;

public sealed class AppInfoResult
{
    [JsonPropertyName("version")] public string Version { get; set; } = "0.5.0";
    [JsonPropertyName("bundledRuntime")] public bool BundledRuntime { get; set; }
    [JsonPropertyName("running")] public bool Running { get; set; }
    [JsonPropertyName("node")] public string Node { get; set; } = "";
    [JsonPropertyName("uiRuntime")] public string UiRuntime { get; set; } = "Avalonia (.NET 9)";
    [JsonPropertyName("defaults")] public StudioConfig? Defaults { get; set; }
    [JsonPropertyName("run")] public RunSnapshot? Run { get; set; }
    [JsonPropertyName("logs")] public List<LogEntry>? Logs { get; set; }
}

public sealed class RunSnapshot
{
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("currentIndex")] public int CurrentIndex { get; set; }
    [JsonPropertyName("total")] public int Total { get; set; }
    [JsonPropertyName("settled")] public int Settled { get; set; }
    [JsonPropertyName("currentEpisode")] public string CurrentEpisode { get; set; } = "";
    [JsonPropertyName("currentStage")] public string CurrentStage { get; set; } = "";
    [JsonPropertyName("estimatedRemainingMs")] public double? EstimatedRemainingMs { get; set; }
    [JsonPropertyName("error")] public string Error { get; set; } = "";
    [JsonPropertyName("counts")] public RunCounts? Counts { get; set; }
}

public sealed class RunCounts
{
    [JsonPropertyName("completed")] public int Completed { get; set; }
    [JsonPropertyName("skipped")] public int Skipped { get; set; }
    [JsonPropertyName("failed")] public int Failed { get; set; }
    [JsonPropertyName("interrupted")] public int Interrupted { get; set; }
}

public sealed class LogEntry
{
    [JsonPropertyName("at")] public string At { get; set; } = "";
    [JsonPropertyName("level")] public string Level { get; set; } = "info";
    [JsonPropertyName("message")] public string Message { get; set; } = "";
}

public sealed class BatchInspectResult
{
    [JsonPropertyName("rows")] public List<EpisodeRowDto> Rows { get; set; } = [];
    [JsonPropertyName("warning")] public string? Warning { get; set; }
    [JsonPropertyName("validationError")] public string ValidationError { get; set; } = "";
    [JsonPropertyName("active")] public bool Active { get; set; }
    [JsonPropertyName("run")] public RunSnapshot? Run { get; set; }
    [JsonPropertyName("musicGroups")] public List<MusicGroupDto> MusicGroups { get; set; } = [];
    [JsonPropertyName("inputVideoCount")] public int InputVideoCount { get; set; }
    [JsonPropertyName("reportPath")] public string ReportPath { get; set; } = "";
    [JsonPropertyName("errorLogPath")] public string ErrorLogPath { get; set; } = "";
    [JsonPropertyName("paths")] public Dictionary<string, PathStatusDto>? Paths { get; set; }
    [JsonPropertyName("tools")] public Dictionary<string, ToolStatusDto>? Tools { get; set; }
    [JsonPropertyName("model")] public ModelStatusItem? Model { get; set; }
}

public sealed class PathStatusDto
{
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
}

public sealed class ToolStatusDto
{
    [JsonPropertyName("available")] public bool Available { get; set; }
    [JsonPropertyName("version")] public string Version { get; set; } = "";
}

public sealed class MusicGroupDto
{
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("usable")] public int? Usable { get; set; }
}

public sealed class EpisodeRowDto
{
    [JsonPropertyName("episode")] public string Episode { get; set; } = "";
    [JsonPropertyName("videoPath")] public string VideoPath { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "pending";
    [JsonPropertyName("duration")] public double? Duration { get; set; }
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("moods")] public List<string> Moods { get; set; } = [];
    [JsonPropertyName("trackCount")] public int? TrackCount { get; set; }
    [JsonPropertyName("tracks")] public List<string> Tracks { get; set; } = [];
    [JsonPropertyName("outputPath")] public string OutputPath { get; set; } = "";
    [JsonPropertyName("finalVideoPath")] public string FinalVideoPath { get; set; } = "";
    [JsonPropertyName("timelinePath")] public string TimelinePath { get; set; } = "";
    [JsonPropertyName("transcriptPath")] public string TranscriptPath { get; set; } = "";
    [JsonPropertyName("error")] public string Error { get; set; } = "";
    [JsonPropertyName("updatedAt")] public string UpdatedAt { get; set; } = "";
}

public sealed class ModelsStatusResult
{
    [JsonPropertyName("whisper")] public ModelStatusItem? Whisper { get; set; }
    [JsonPropertyName("vocal")] public VocalModelStatusItem? Vocal { get; set; }
    [JsonPropertyName("semantic")] public SemanticModelStatusItem? Semantic { get; set; }
}

public sealed class ModelStatusItem
{
    [JsonPropertyName("exists")] public bool Exists { get; set; }
    [JsonPropertyName("sizeBytes")] public long SizeBytes { get; set; }
    [JsonPropertyName("path")] public string Path { get; set; } = "";
}

public sealed class VocalModelStatusItem
{
    [JsonPropertyName("available")] public bool Available { get; set; }
    [JsonPropertyName("engine")] public string Engine { get; set; } = "";
    [JsonPropertyName("sizeBytes")] public long SizeBytes { get; set; }
    [JsonPropertyName("version")] public string Version { get; set; } = "";
}

public sealed class SemanticModelStatusItem
{
    [JsonPropertyName("available")] public bool Available { get; set; }
    [JsonPropertyName("sizeBytes")] public long SizeBytes { get; set; }
    [JsonPropertyName("modelName")] public string ModelName { get; set; } = "";
}

public sealed class MusicLibraryResult
{
    [JsonPropertyName("total")] public int Total { get; set; }
    [JsonPropertyName("usable")] public int Usable { get; set; }
    [JsonPropertyName("playable")] public int Playable { get; set; }
    [JsonPropertyName("strictInstrumental")] public bool StrictInstrumental { get; set; }
    [JsonPropertyName("counts")] public Dictionary<string, int>? Counts { get; set; }
    [JsonPropertyName("musicGroups")] public List<MusicGroupDto> MusicGroups { get; set; } = [];
    [JsonPropertyName("files")] public List<MusicTrackDto> Files { get; set; } = [];
    [JsonPropertyName("checkedAt")] public string CheckedAt { get; set; } = "";
}

public sealed class MusicTrackDto
{
    [JsonPropertyName("file")] public string File { get; set; } = "";
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("eligible")] public bool Eligible { get; set; }
    [JsonPropertyName("playable")] public bool Playable { get; set; }
    [JsonPropertyName("duration")] public double? Duration { get; set; }
    [JsonPropertyName("cueIn")] public double? CueIn { get; set; }
    [JsonPropertyName("intensity")] public string? Intensity { get; set; }
    [JsonPropertyName("review")] public string? Review { get; set; }
}

public sealed class EpisodeDetailResult
{
    [JsonPropertyName("episode")] public string Episode { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("duration")] public double Duration { get; set; }
    [JsonPropertyName("freezeTail")] public string FreezeTail { get; set; } = "0:00";
    [JsonPropertyName("freezeTailSeconds")] public double FreezeTailSeconds { get; set; }
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("outputPath")] public string OutputPath { get; set; } = "";
    [JsonPropertyName("finalVideoPath")] public string FinalVideoPath { get; set; } = "";
    [JsonPropertyName("finalVideoExists")] public bool FinalVideoExists { get; set; }
    [JsonPropertyName("timelinePath")] public string TimelinePath { get; set; } = "";
    [JsonPropertyName("transcriptPath")] public string TranscriptPath { get; set; } = "";
    [JsonPropertyName("timeline")] public List<TimelineSegmentDto> Timeline { get; set; } = [];
    [JsonPropertyName("transcript")] public List<TranscriptLineDto> Transcript { get; set; } = [];
    [JsonPropertyName("analysis")] public EpisodeAnalysisDto? Analysis { get; set; }
}

public sealed class EpisodeAnalysisDto
{
    [JsonPropertyName("trackCount")] public int? TrackCount { get; set; }
    [JsonPropertyName("sceneCutCount")] public int? SceneCutCount { get; set; }
    [JsonPropertyName("planningSource")] public string? PlanningSource { get; set; }
    [JsonPropertyName("sceneCandidates")] public List<SceneCandidateDto>? SceneCandidates { get; set; }
}

public sealed class SceneCandidateDto
{
    [JsonPropertyName("time")] public double Time { get; set; }
    [JsonPropertyName("score")] public double Score { get; set; }
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
}

public sealed class TimelineSegmentDto
{
    [JsonPropertyName("segment")] public int Segment { get; set; }
    [JsonPropertyName("start")] public double Start { get; set; }
    [JsonPropertyName("end")] public double End { get; set; }
    [JsonPropertyName("mood")] public string Mood { get; set; } = "";
    [JsonPropertyName("track")] public string Track { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("duckSegments")] public List<List<double>>? DuckSegments { get; set; }

    [JsonIgnore]
    public string RangeText => $"{Fmt(Start)} - {Fmt(End)}";

    private static string Fmt(double sec)
    {
        var ts = TimeSpan.FromSeconds(Math.Max(0, sec));
        return ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
    }
}

public sealed class TranscriptLineDto
{
    [JsonPropertyName("start")] public double Start { get; set; }
    [JsonPropertyName("end")] public double End { get; set; }
    [JsonPropertyName("text")] public string Text { get; set; } = "";
}

public sealed class WebAiExportResult
{
    [JsonPropertyName("prompt")] public string Prompt { get; set; } = "";
    [JsonPropertyName("episodeCount")] public int EpisodeCount { get; set; }
    [JsonPropertyName("missingTranscripts")] public List<string> MissingTranscripts { get; set; } = [];
}

public sealed class WebAiPlansResult
{
    [JsonPropertyName("count")] public int Count { get; set; }
    [JsonPropertyName("plans")] public Dictionary<string, object>? Plans { get; set; }
    [JsonPropertyName("formattedJson")] public string FormattedJson { get; set; } = "";
}

public sealed class ResolveImportResult
{
    [JsonPropertyName("key")] public string Key { get; set; } = "";
    [JsonPropertyName("path")] public string Path { get; set; } = "";
}

public sealed class CacheInfoResult
{
    [JsonPropertyName("bytes")] public long Bytes { get; set; }
    [JsonPropertyName("files")] public int Files { get; set; }
    [JsonPropertyName("path")] public string Path { get; set; } = "";
}
