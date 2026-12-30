using System;
using System.IO;
using System.Text.Json;
using BgmStudio.Models;

namespace BgmStudio.Services;

public sealed class ConfigStore
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _configPath;

    public ConfigStore()
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "BgmStudio");
        Directory.CreateDirectory(dir);
        _configPath = Path.Combine(dir, "config.json");
    }

    public StudioConfig Load()
    {
        try
        {
            if (File.Exists(_configPath))
            {
                var json = File.ReadAllText(_configPath);
                var parsed = JsonSerializer.Deserialize<StudioConfig>(json, JsonOpts);
                if (parsed is not null)
                {
                    bool migrated = false;
                    // Migrate legacy all-4-outputs default to clean video-only default once
                    if (parsed.ConfigSchemaVersion < 2)
                    {
                        if (parsed.OutputVideo && parsed.OutputAudio && parsed.OutputTimeline && parsed.OutputTranscript)
                        {
                            parsed.OutputAudio = false;
                            parsed.OutputTimeline = false;
                            parsed.OutputTranscript = false;
                        }
                        migrated = true;
                    }
                    // Migrate v3: adaptive loudness stays implicit on; auto-duck defaults off
                    if (parsed.ConfigSchemaVersion < 3)
                    {
                        parsed.AutoDuck = false;
                        parsed.AdaptiveLoudness = true;
                        parsed.ConfigSchemaVersion = 3;
                        migrated = true;
                    }
                    if (migrated) Save(parsed);
                    return parsed;
                }
            }
        }
        catch { /* fallback to defaults */ }

        return new StudioConfig();
    }

    public void Save(StudioConfig config)
    {
        try
        {
            var tmp = _configPath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(config, JsonOpts));
            File.Move(tmp, _configPath, overwrite: true);
        }
        catch { /* best effort persistence */ }
    }
}
