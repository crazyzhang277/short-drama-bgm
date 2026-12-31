using System;
using System.IO;
using System.Text.RegularExpressions;
using Avalonia.Media;

namespace BgmStudio.Models;

/// <summary>
/// Shared mood color palette and label formatter matching the BGM Studio web showcase.
/// Covers all fine subcategories in src/story-planner.js as well as broad Chinese/English mood names.
/// </summary>
public static class MoodStyle
{
    private static readonly Regex PrefixRegex = new(@"^\d{2}[a-z]?_", RegexOptions.Compiled);
    private static readonly Regex SourceTagRegex = new(@"\s*[（(][^）)]*[）)]\s*$", RegexOptions.Compiled);
    private static readonly Regex TechDetailRegex = new(@"（[^）]*新颖度[^）]*）|\([^)]*新颖度[^)]*\)", RegexOptions.Compiled);

    public static string GetPaletteKey(string? mood)
    {
        var key = (mood ?? "").ToLowerInvariant();
        if (ContainsAny(key, "01a", "01b", "悬疑", "暗流", "阴森", "惊悚", "紧张", "suspense", "mystery", "tense", "thriller"))
            return "amber";
        if (ContainsAny(key, "02a", "02b", "03a", "对抗", "危机", "爆发", "冲突", "史诗", "对决", "霸总", "反派", "施压", "压迫", "愤怒", "angry", "conflict", "action", "power"))
            return "red";
        if (ContainsAny(key, "03b", "04_", "酷炫", "打脸", "爽感", "逆袭", "高燃", "励志", "反转", "victory", "epic", "cool"))
            return "violet";
        if (ContainsAny(key, "05a", "05b", "07a", "温柔", "心动", "浪漫", "告白", "暧昧", "温情", "治愈", "甜蜜", "warm", "romantic", "love", "tender"))
            return "rose";
        if (ContainsAny(key, "07b", "08a", "08b", "平静", "极简", "铺底", "空镜", "轻松", "明快", "欢快", "日常", "俏皮", "搞笑", "funny", "calm", "happy", "chill", "neutral"))
            return "green";
        if (ContainsAny(key, "06a", "06b", "09a", "心碎", "哭戏", "虐", "落寞", "失意", "伤感", "悲伤", "委屈", "忧郁", "宴会", "优雅", "sad"))
            return "blue";
        return "blue";
    }

    public static (Color Bg, Color Border, Color Fg) GetColors(string? mood, bool isDark)
    {
        var (lBg, lBd, lFg, dBg, dBd, dFg) = GetPaletteKey(mood) switch
        {
            "amber"  => ("#FEF3C7", "#F59E0B", "#92400E", "#3A2A10", "#B45309", "#FCD34D"),
            "red"    => ("#FEE2E2", "#F87171", "#991B1B", "#3B1414", "#B91C1C", "#FCA5A5"),
            "rose"   => ("#FCE7F3", "#F472B6", "#9D174D", "#3A1530", "#BE185D", "#F9A8D4"),
            "violet" => ("#EDE9FE", "#8B5CF6", "#5B21B6", "#2A1F45", "#6D28D9", "#C4B5FD"),
            "green"  => ("#D1FAE5", "#10B981", "#065F46", "#0F2E22", "#047857", "#6EE7B7"),
            _        => ("#EFF6FF", "#60A5FA", "#1E40AF", "#172554", "#2563EB", "#93C5FD"),
        };
        return isDark
            ? (Color.Parse(dBg), Color.Parse(dBd), Color.Parse(dFg))
            : (Color.Parse(lBg), Color.Parse(lBd), Color.Parse(lFg));
    }

    public static string ShortenMood(string? mood, bool compact = false)
    {
        if (string.IsNullOrWhiteSpace(mood)) return "配乐";
        var s = SourceTagRegex.Replace(mood.Trim(), "");
        s = PrefixRegex.Replace(s, "");
        var parts = s.Split('_', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0) return "配乐";
        if (compact || parts.Length == 1) return parts[0];
        return $"{parts[0]} · {parts[1]}";
    }

    public static string ShortenTrack(string? track)
    {
        if (string.IsNullOrWhiteSpace(track)) return "留白";
        var normalized = track.Replace('\\', '/');
        var file = Path.GetFileNameWithoutExtension(normalized);
        return string.IsNullOrWhiteSpace(file) ? normalized : file;
    }

    public static string ShortenReason(string? reason, double startSec)
    {
        if (string.IsNullOrWhiteSpace(reason)) return "";
        var clean = TechDetailRegex.Replace(reason.Trim(), "");
        if (clean.Contains("转场必换") || clean.Contains("场景变化"))
        {
            var ts = TimeSpan.FromSeconds(Math.Max(0, startSec));
            var t = ts.TotalHours >= 1 ? ts.ToString(@"hh\:mm\:ss") : ts.ToString(@"mm\:ss");
            return $"{t} 换场，自动切歌";
        }
        if (clean.StartsWith("网页AI协同：", StringComparison.Ordinal))
            return clean["网页AI协同：".Length..].Trim();
        var parts = clean.Split(['；', ';'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var first = parts.Length > 0 ? parts[0] : clean;
        first = Regex.Replace(first, @"^配乐建议\s*[:：]\s*", "").Trim();
        first = PrefixRegex.Replace(first, "").Replace('_', ' ').Trim();
        if (first.Length > 0 && clean.Contains("配乐建议"))
        {
            var shortMood = ShortenMood(first.Replace(' ', '_'), compact: true);
            return $"剧情匹配 · {shortMood}";
        }
        return first.Length > 26 ? first[..26] + "…" : first;
    }

    private static bool ContainsAny(string haystack, params string[] needles)
    {
        foreach (var n in needles)
        {
            if (haystack.Contains(n, StringComparison.Ordinal)) return true;
        }
        return false;
    }
}
