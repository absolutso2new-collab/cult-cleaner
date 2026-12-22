; ==============================================================================
; Cult Cleaner — custom NSIS script (electron-builder, assisted installer)
;
; Goals
;   1. Dark, coherent look: welcome/finish pages + header share the app's #0C0C0E.
;   2. Install / uninstall never hang and never wait for a button at the end.
;   3. No file locks: the app and every child process it spawned are gone
;      before a single file is touched.
;
; NOTE on the old script: every bare `nsExec::Exec` leaves its exit code on the
; NSIS stack. Nobody popped it, so un.onInit / the uninstall section continued
; with a polluted stack, and the `taskkill /FI "WINDOWTITLE ..."` filter has to
; query window titles, which can block forever on a hung window. Both are gone.
; ==============================================================================

; These must be defined before assistedInstaller.nsh inserts the MUI pages.
; customHeader runs after the pages, so defines there would be too late.
!ifndef MUI_BGCOLOR
  !define MUI_BGCOLOR 0C0C0E
!endif
!ifndef MUI_TEXTCOLOR
  !define MUI_TEXTCOLOR F4F4F5
!endif
!ifndef MUI_HEADERIMAGE_RIGHT
  !define MUI_HEADERIMAGE_RIGHT
!endif
!ifndef MUI_INSTFILESPAGE_COLORS
  !define MUI_INSTFILESPAGE_COLORS "F4F4F5 0C0C0E"
!endif
!ifndef MUI_INSTFILESPAGE_PROGRESSBAR
  !define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
!endif
!ifndef MUI_WELCOMEPAGE_TITLE
  !define MUI_WELCOMEPAGE_TITLE "Cult Cleaner"
!endif
!ifndef MUI_WELCOMEPAGE_TEXT
  !define MUI_WELCOMEPAGE_TEXT "Чистая Windows без лишнего: очистка, твики и ИИ-ассистент.$\r$\n$\r$\nУстановка займёт меньше минуты. Нажмите «Далее»."
!endif
!ifndef MUI_FINISHPAGE_TITLE
  !define MUI_FINISHPAGE_TITLE "Cult Cleaner установлен"
!endif
!ifndef MUI_FINISHPAGE_TEXT
  !define MUI_FINISHPAGE_TEXT "Готово. Запустите программу и нажмите «Начать оптимизацию» — первые рекомендации появятся через несколько секунд."
!endif
!ifndef MUI_UNTEXT_FINISH_INFO_TITLE
  !define MUI_UNTEXT_FINISH_INFO_TITLE "Cult Cleaner удалён"
!endif
!ifndef MUI_UNTEXT_FINISH_INFO_TEXT
  !define MUI_UNTEXT_FINISH_INFO_TEXT "Программа удалена. Настройки, лицензия и журнал обновлений сохранены — их можно удалить вручную."
!endif

; A branded welcome page before the install-mode/directory pages.
!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend

; ---------- One dark theme for the whole wizard --------------------------------
; The stock wizard is dark only on the welcome/finish pages: the window frame,
; the button bar and the progress page stay Windows-light, which looks patched
; together. These functions repaint all of it with the app's palette.
;   page / bar background  #0C0C0E      text #F4F4F5      muted #A1A1AA
;   accent (progress bar)  #FF7A00      track #26262B
; Colours are written as 0xRRGGBB for SetCtlColors and as 0x00BBGGRR (COLORREF)
; for the Win32 messages. Every System::Call is best-effort: on an old Windows
; the attribute is simply ignored and the wizard keeps its standard look.
!macro CC_THEME_FUNCS P
  Function ${P}CcGuiInit
    Push $0
    ; Dark title bar (Win10 2004+/Win11); on Win11 also paint caption + border to match the page.
    System::Call 'dwmapi::DwmSetWindowAttribute(i $HWNDPARENT, i 20, *i 1, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(i $HWNDPARENT, i 35, *i 0x0E0C0C, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(i $HWNDPARENT, i 34, *i 0x0E0C0C, i 4)'
    System::Call 'dwmapi::DwmSetWindowAttribute(i $HWNDPARENT, i 36, *i 0xF5F4F4, i 4)'
    ; Button bar behind Back / Next / Cancel.
    SetCtlColors $HWNDPARENT 0xF4F4F5 0x0C0C0E
    ; Divider lines (under the header, above the buttons) and the branding text.
    GetDlgItem $0 $HWNDPARENT 1045
    System::Call 'user32::MoveWindow(i r0, i -3000, i 0, i 500, i 2, i 0)'
    GetDlgItem $0 $HWNDPARENT 1036
    System::Call 'user32::MoveWindow(i r0, i -3000, i 0, i 500, i 2, i 0)'
    GetDlgItem $0 $HWNDPARENT 1035
    System::Call 'user32::MoveWindow(i r0, i -3000, i 0, i 500, i 2, i 0)'
    ; Branding line: dark background; its text is blank (see customHeader), the wordmark already sits in the header.
    GetDlgItem $0 $HWNDPARENT 1028
    SetCtlColors $0 0x71717A 0x0C0C0E
    ; Header subtitle: muted grey instead of the default tint.
    GetDlgItem $0 $HWNDPARENT 1038
    SetCtlColors $0 0xA1A1AA 0x0C0C0E
    Pop $0
  FunctionEnd

  ; Finish page: the "Run Cult Cleaner" checkbox is themed by Windows, so its label stays black on the dark page and
  ; SetCtlColors cannot recolour it. The label is moved into a plain STATIC next to the (now text-less) checkbox box.
  Function ${P}CcFinishShow
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    ; MUI2 builds the finish page with nsDialogs: the controls have no fixed ids, and the page is the only
    ; place with a Button child (the run-after-finish checkbox).
    FindWindow $0 "#32770" "" $HWNDPARENT
    ; The previous (progress) page dialog is still a sibling; it owns the "Details" button 1027, the finish page does not.
    GetDlgItem $2 $0 1027
    StrCmp $2 0 +2
    FindWindow $0 "#32770" "" $HWNDPARENT $0
    FindWindow $1 "Button" "" $0
    StrCmp $1 0 ccfin_done
      System::Call 'user32::GetWindowTextW(i r1, w .r4, i 256)'
      System::Call '*(i,i,i,i) i .r5'
      System::Call 'user32::GetWindowRect(i r1, i r5)'
      System::Call '*$5(i .r6, i .r7, i .r8, i .r9)'
      System::Call 'user32::ScreenToClient(i r0, i r5)'
      System::Call '*$5(i .r2, i .r3)'
      System::Call 'kernel32::GlobalFree(i r5)'
      IntOp $8 $8 - $6
      IntOp $9 $9 - $7
      ; box only: 18 px; label to the right of it
      SendMessage $1 0xC 0 "STR:"
      System::Call 'user32::MoveWindow(i r1, i r2, i r3, i 18, i r9, i 1)'
      IntOp $2 $2 + 22
      IntOp $8 $8 - 22
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r4, i 0x50000000, i r2, i r3, i r8, i r9, i r0, i 0, i 0, i 0) i .r6'
      SendMessage $0 0x31 0 0 $7
      SendMessage $6 0x30 $7 1
      SetCtlColors $6 0xF4F4F5 0x0C0C0E
    ccfin_done:
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Progress page: dark background, flat accent progress bar.
  Function ${P}CcInstShow
    Push $0
    Push $1
    FindWindow $0 "#32770" "" $HWNDPARENT
    SetCtlColors $0 0xF4F4F5 0x0C0C0E
    GetDlgItem $1 $0 1006
    SetCtlColors $1 0xA1A1AA 0x0C0C0E
    GetDlgItem $1 $0 1004
    System::Call 'uxtheme::SetWindowTheme(i r1, w "", w "")'
    SendMessage $1 0x409 0 0x007AFF
    SendMessage $1 0x2001 0 0x2B2626
    Pop $1
    Pop $0
  FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
  !insertmacro CC_THEME_FUNCS "un."
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.CcGuiInit
!else
  !insertmacro CC_THEME_FUNCS ""
  !define MUI_CUSTOMFUNCTION_GUIINIT CcGuiInit
!endif

; Progress page hook (inserted right before MUI_PAGE_INSTFILES).
!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW CcInstShow
!macroend

; Finish page = electron-builder's default (run-after-finish checkbox) plus the dark-theme hook above.
!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW CcFinishShow
  !insertmacro MUI_PAGE_FINISH
!macroend

; "Install for all users / only for me" is a plain light-grey page that breaks the
; look and asks a question nobody needs: install per-user (the existing mode), unless
; an old machine-wide install exists, in which case keep the choice.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    StrCmp $hasPerMachineInstallation "1" +2 0
    StrCpy $isForceCurrentInstall "1"
  !endif
!macroend

; ---------- Look (only affects the wizard / finish pages and the header) -----
!macro customHeader
  BrandingText " "
  ShowInstDetails nevershow
  ShowUninstDetails nevershow
!macroend

; ---------- Process control ---------------------------------------------------
; Kills the app and its whole process tree (renderer, GPU, utility, PowerShell
; pollers). nsExec's exit code is POPPED, the caller's $R9 is preserved, and a
; short Sleep lets Windows release file handles before RMDir runs.
!macro CC_KILL_APP
  Push $R9
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $R9   ; exit code of taskkill (128 = "not running", perfectly fine)
  Pop $R9   ; restore the caller's $R9
  Sleep 350
!macroend

; Replaces electron-builder's "is the app running" check. The stock one starts PowerShell three times
; (availability, policy, process list) plus fixed pauses before the first page appears; on an update that is
; a visible pause between "Restart and install" and the installer window. The app is simply closed by name.
!macro customCheckAppRunning
  !insertmacro CC_KILL_APP
!macroend

!macro customInit
  !insertmacro CC_KILL_APP
  SetAutoClose true          ; progress page advances by itself when done
!macroend

!macro customUnInit
  !insertmacro CC_KILL_APP
  SetAutoClose true          ; uninstaller closes itself — nothing to click
!macroend

!macro customUnInstall
  ; The uninstall progress page has no show-hook of its own (the multi-user page eats it): theme it here.
  Call un.CcInstShow
  ; Last safety net right before files are removed.
  !insertmacro CC_KILL_APP
!macroend
