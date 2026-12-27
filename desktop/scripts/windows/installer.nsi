; The Windows installer: for your user only, in %LOCALAPPDATA%\Programs, without admin rights and
; without questions. The app's own updates run it with /S /UPDATE /LOG=<file>: it waits for the app
; to quit, keeps the version that is there until the new one is in place, and starts the app again.
;   makensis -DVERSION -DNAME -DEXE -DID -DSCHEME -DOUT installer.nsi   (the app in /app)

Unicode true
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include WinVer.nsh

!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
; In NSIS texts a single & marks a shortcut key.
!searchreplace SHOWN "${NAME}" "&" "&&"

Name "${NAME}" "${SHOWN}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${EXE}"
RequestExecutionLevel user
!ifdef QUICK
  SetCompressor zlib
!else
  SetCompressor /SOLID lzma
!endif
ManifestDPIAware true
ManifestSupportedOS all
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "MIT License"

!define MUI_ICON /icon/icon.ico
!define MUI_UNICON /icon/icon.ico
!define MUI_FINISHPAGE_TITLE "${SHOWN} is installed"
!define MUI_FINISHPAGE_TEXT "It is in the Start menu. While it runs, its icon is beside the clock, maybe behind the arrow there."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${SHOWN}"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Update
Var Log

; The last line of the log is what the app shows when an update didn't get through.
Function WriteLog ; the text on the stack
  Exch $8
  DetailPrint "$8"
  ${If} $Log != ""
    FileOpen $9 "$Log" a
    FileSeek $9 0 END
    FileWrite $9 "$8$\r$\n"
    FileClose $9
  ${EndIf}
  Pop $8
FunctionEnd
!define Say "!insertmacro SayIt"
!macro SayIt text
  Push "${text}"
  Call WriteLog
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "${SHOWN} needs Windows 10 or later." /SD IDOK
    Abort
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/LOG=" $Log
  ${If} ${Errors}
    StrCpy $Log ""
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${If} ${Errors}
    StrCpy $Update 0
  ${Else}
    StrCpy $Update 1
  ${EndIf}
FunctionEnd

; Moves the version that is there aside; a file still in use means the app still runs.
Function MoveOldAside
  StrCpy $2 0
  RMDir /r "$INSTDIR.before-update"
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\*.*"
      Return
    ${EndIf}
    ClearErrors
    Rename "$INSTDIR" "$INSTDIR.before-update"
    ${IfNot} ${Errors}
      Return
    ${EndIf}
    IntOp $2 $2 + 1
    Sleep 250
    ${If} $2 > 8
    ${AndIf} $Update == 0
      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${SHOWN} is running. Quit it (its icon beside the clock, then Quit) and press Retry." /SD IDCANCEL IDRETRY`
        StrCpy $2 0
      ${Else}
        ${Say} "${NAME} is still running; nothing was changed"
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${ElseIf} $2 > 240
      ${Say} "its files were still in use after a minute; nothing was changed"
      SetErrorLevel 2
      Exec '"$INSTDIR\${EXE}.exe"'
      Quit
    ${EndIf}
  ${Loop}
FunctionEnd

Section
  SetShellVarContext current
  Call MoveOldAside
  ClearErrors
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "/app/*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} ${Errors}
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR"
    ${If} ${FileExists} "$INSTDIR.before-update\*.*"
      Rename "$INSTDIR.before-update" "$INSTDIR"
      ${Say} "the new files couldn't be written (is the disk full?); the version before is back"
      ${If} $Update == 1
        Exec '"$INSTDIR\${EXE}.exe"'
      ${EndIf}
    ${Else}
      ${Say} "the files couldn't be written (is the disk full?)"
    ${EndIf}
    MessageBox MB_ICONSTOP "${SHOWN} couldn't be installed: its files couldn't be written. Is the disk full?" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR.before-update"

  CreateShortcut "$SMPROGRAMS\${EXE}.lnk" "$INSTDIR\${EXE}.exe" "" "$INSTDIR\${EXE}.exe" 0 SW_SHOWNORMAL "" "${NAME}"
  ; Who a notification is from.
  WriteRegStr HKCU "Software\Classes\AppUserModelId\${ID}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\${ID}" "IconUri" "$INSTDIR\icon.png"
  WriteRegStr HKCU "Software\Classes\${SCHEME}" "" "URL:${NAME}"
  WriteRegStr HKCU "Software\Classes\${SCHEME}" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\${SCHEME}\shell\open\command" "" '"$INSTDIR\${EXE}.exe" "%1"'
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${EXE}.exe"
  WriteRegStr HKCU "${UNINSTALL}" "Publisher" "Philipp258"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTALL}" "EstimatedSize" "$0"
  ${Say} "installed"
  ${If} $Update == 1
    Exec '"$INSTDIR\${EXE}.exe"'
  ${EndIf}
SectionEnd

Section Uninstall
  SetShellVarContext current
  ; It must not run any more: a file in use can't be renamed.
  retry:
  ClearErrors
  Rename "$INSTDIR\${EXE}.exe" "$INSTDIR\removed.exe"
  ${If} ${Errors}
  ${AndIf} ${FileExists} "$INSTDIR\${EXE}.exe"
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${SHOWN} is running. Quit it (its icon beside the clock, then Quit) and press Retry." /SD IDCANCEL IDRETRY retry
    SetErrorLevel 2
    Quit
  ${EndIf}
  RMDir /r "$INSTDIR"
  Delete "$SMPROGRAMS\${EXE}.lnk"
  DeleteRegKey HKCU "Software\Classes\${SCHEME}"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${ID}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${NAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${NAME}"
  DeleteRegKey HKCU "${UNINSTALL}"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete everything it kept: your recordings, their texts, your settings and keys?" /SD IDNO IDNO keep
  RMDir /r "$APPDATA\${NAME}"
  keep:
SectionEnd
