Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.5.1"
!endif
!ifndef STAGE_DIR
  !error "STAGE_DIR must be defined"
!endif
!ifndef OUT_FILE
  !error "OUT_FILE must be defined"
!endif

!define APP_NAME "自动配背景音乐工作台"
!define APP_EXE "自动配背景音乐工作台.exe"
; Exact electron-builder UUID v5 for appId "com.bgmstudio.shortdrama" so v0.3/v0.4 upgrades seamlessly in-place.
!define APP_GUID "edfd171e-e8e6-5037-bb88-c9c78f6e91ef"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_GUID}"
!define APP_REG_KEY "Software\${APP_GUID}"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\short-drama-bgm-mvp"
RequestExecutionLevel user
SetCompressor zlib

!define MUI_ABORTWARNING
!ifdef APP_ICON
  !define MUI_ICON "${APP_ICON}"
  !define MUI_UNICON "${APP_ICON}"
!endif
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Var ShouldAutoRun

Function .onInit
  StrCpy $ShouldAutoRun "0"

  ; Respect legacy electron-updater CLI flags (--updated / --force-run)
  ${GetParameters} $R0
  ${GetOptions} $R0 "--updated" $R1
  IfErrors +2 0
    StrCpy $ShouldAutoRun "1"
  ${GetOptions} $R0 "--force-run" $R1
  IfErrors +2 0
    StrCpy $ShouldAutoRun "1"

  ; Auto-detect previous Electron or Native installation directory from registry
  ReadRegStr $0 HKCU "${APP_REG_KEY}" "InstallLocation"
  StrCmp $0 "" 0 UseFoundDir
  ReadRegStr $0 HKCU "${UNINST_KEY}" "InstallLocation"
  StrCmp $0 "" DoneInit UseFoundDir

  UseFoundDir:
    StrCpy $INSTDIR $0
  DoneInit:
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"

  ; Gracefully stop any running legacy/current instance before overwriting files
  nsExec::ExecToLog 'taskkill /F /T /IM "${APP_EXE}"'
  nsExec::ExecToLog 'taskkill /F /T /IM "bgm-transcriber.exe"'
  Sleep 800

  ; Clean legacy Electron / Chromium files if upgrading from v0.3.x / v0.4.x
  ; User config in %APPDATA% and media outputs in Documents are NEVER touched.
  IfFileExists "$INSTDIR\resources\app.asar" 0 +2
    RMDir /r "$INSTDIR\resources"
  IfFileExists "$INSTDIR\locales\*.*" 0 +2
    RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\chrome_*.pak"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\vulkan-1.dll"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\Uninstall ${APP_NAME}.exe"

  ; Clean previous native runtime/backend folders for a crisp replacement
  RMDir /r "$INSTDIR\backend"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\libvlc"

  ; Extract new self-contained C# Avalonia app + runtime
  File /r "${STAGE_DIR}\*.*"

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Shortcuts
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe"

  ; Update shared registry identity (prevents duplicate entries in Installed Apps)
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0

  WriteRegStr HKCU "${APP_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME} ${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "BGM Studio"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
SectionEnd

Function .onInstSuccess
  StrCmp $ShouldAutoRun "1" 0 DoneSuccess
    Exec '"$INSTDIR\${APP_EXE}"'
  DoneSuccess:
FunctionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /T /IM "${APP_EXE}"'
  nsExec::ExecToLog 'taskkill /F /T /IM "bgm-transcriber.exe"'
  Sleep 500

  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"

  RMDir /r "$INSTDIR\backend"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\libvlc"
  RMDir /r "$INSTDIR\licenses"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_REG_KEY}"
SectionEnd
