using Avalonia.Controls;
using Avalonia.Interactivity;
using BgmStudio.ViewModels;

namespace BgmStudio.Views;

public partial class SettingsView : UserControl
{
    public SettingsView()
    {
        InitializeComponent();
    }

    private void OnToggleExtraOutputs(object? sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm) vm.ShowExtraOutputFiles = !vm.ShowExtraOutputFiles;
    }
}
