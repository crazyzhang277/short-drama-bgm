using System.Linq;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using BgmStudio.ViewModels;

namespace BgmStudio.Views;

public partial class DeskView : UserControl
{
    public DeskView()
    {
        InitializeComponent();
        FreezeTailSecondsBox.AddHandler(TextInputEvent, OnDigitOnlyTextInput, RoutingStrategies.Tunnel);
        FreezeTailFramesBox.AddHandler(TextInputEvent, OnDigitOnlyTextInput, RoutingStrategies.Tunnel);
    }

    private void OnDigitOnlyTextInput(object? sender, TextInputEventArgs e)
    {
        if (!string.IsNullOrEmpty(e.Text) && !e.Text.All(char.IsAsciiDigit))
        {
            e.Handled = true;
        }
    }

    private void OnFreezeTailPartLostFocus(object? sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.NormalizeFreezeTailParts();
    }

    private void OnEpisodeRowPressed(object? sender, PointerPressedEventArgs e)
    {
        if (DataContext is MainViewModel vm && sender is Border { DataContext: EpisodeRowViewModel row })
        {
            vm.SelectedEpisode = row;
        }
    }

    private void OnToggleLibraryDrawer(object? sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.ShowLibraryDrawer = !vm.ShowLibraryDrawer;
    }

    private void OnToggleLogsDrawer(object? sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.ShowLogsDrawer = !vm.ShowLogsDrawer;
    }

    private void OnToggleAdvancedParams(object? sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.ShowAdvancedParams = !vm.ShowAdvancedParams;
    }
}
