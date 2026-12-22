; Стенд для просмотра страниц установщика без установки настоящего приложения:
; те же стили (resources/installer.nsh), те же картинки, пустая «установка» в %TEMP%\cc-preview.
; Сборка и снимки: node scripts/installer-preview/run.mjs --out=<папка>
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!define APP_EXECUTABLE_FILENAME "cc-preview-nothing.exe"
!define RES "..\..\resources"
Name "Cult Cleaner"
OutFile "${OUTFILE}"
RequestExecutionLevel user
InstallDir "$TEMP\cc-preview"
!define MUI_ICON "${RES}\icon.ico"
!define MUI_UNICON "${RES}\icon.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${RES}\installerHeader.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${RES}\installerSidebar.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${RES}\uninstallerSidebar.bmp"
!define MUI_UNHEADERIMAGE_BITMAP "${RES}\installerHeader.bmp"
!include "${RES}\installer.nsh"
!insertmacro customWelcomePage
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "x"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить Cult Cleaner"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW CcFinishShow
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro customHeader
Section
  SetAutoClose false
  SetOutPath $INSTDIR
  DetailPrint "Copying files"
  Sleep 6000
SectionEnd
