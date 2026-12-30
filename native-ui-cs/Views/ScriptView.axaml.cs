using Avalonia.Controls;
using Avalonia.Input;
using BgmStudio.Models;
using BgmStudio.ViewModels;

namespace BgmStudio.Views;

public partial class ScriptView : UserControl
{
    public ScriptView()
    {
        InitializeComponent();
    }

    private void OnLinePressed(object? sender, PointerPressedEventArgs e)
    {
        if (sender is Border { DataContext: TranscriptLineDto line })
        {
            if (DataContext is MainViewModel vm) vm.PlayheadSeconds = line.Start;
            ScriptMonitor.SeekTo(line.Start);
        }
    }
}
