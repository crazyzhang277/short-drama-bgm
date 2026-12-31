using System;
using Avalonia;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Avalonia.Styling;
using BgmStudio.Services;
using BgmStudio.ViewModels;
using BgmStudio.Views;

namespace BgmStudio;

public partial class App : Application
{
    public override void Initialize()
    {
        AvaloniaXamlLoader.Load(this);
    }

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            var configStore = new ConfigStore();
            var config = configStore.Load();
            RequestedThemeVariant = string.Equals(config.Theme, "dark", StringComparison.OrdinalIgnoreCase)
                ? ThemeVariant.Dark
                : ThemeVariant.Light;

            var rpc = new RpcClient();
            var media = new MediaService();
            var version = typeof(App).Assembly.GetName().Version?.ToString(3) ?? "0.5.7";
            var updater = new UpdateService(version);

            var vm = new MainViewModel(rpc, configStore, config, media, updater, () =>
            {
                desktop.Shutdown();
            });

            var window = new MainWindow { DataContext = vm };
            desktop.MainWindow = window;

            desktop.ShutdownRequested += async (_, _) =>
            {
                media.Dispose();
                updater.Dispose();
                await rpc.DisposeAsync();
            };

            var args = desktop.Args ?? [];
            string? captureDir = null;
            var previewUpdateBanner = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--capture-dir" && i + 1 < args.Length) captureDir = args[i + 1];
                else if (args[i] == "--preview-update-banner") previewUpdateBanner = true;
            }

            if (previewUpdateBanner)
            {
                window.Opened += (_, _) =>
                {
                    window.Topmost = true;
                    window.Activate();
                    window.Topmost = false;
                    window.PreviewUpdateBanner("0.5.7");
                };
            }

            _ = vm.InitializeAsync().ContinueWith(_ =>
            {
                if (!string.IsNullOrWhiteSpace(captureDir))
                {
                    Avalonia.Threading.Dispatcher.UIThread.Post(() => _ = window.RunVisualCaptureAsync(captureDir, () => desktop.Shutdown()));
                }
            });
        }

        base.OnFrameworkInitializationCompleted();
    }
}
