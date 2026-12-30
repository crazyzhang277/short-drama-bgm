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
                if (parsed is not null) return parsed;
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
