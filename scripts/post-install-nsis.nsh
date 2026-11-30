; KnOwly installer pages (electron-builder assisted NSIS installer, per user).
;   Welcome → folder → shortcuts (desktop: KnOwly / KnOwly Settings) → install →
;   finish (run KnOwly / open KnOwly Settings with the guided tour).
; The Start menu always gets both apps. Settings, keys and notes live in
; %APPDATA%\Knowly, so updates and uninstalling never touch them.
; Texts: Ukrainian, English, Russian (picked from the Windows language).

!include nsDialogs.nsh
!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER
  Var KnDesktopMain
  Var KnDesktopSettings
  Var KnCheckMain
  Var KnCheckSettings
!endif

!define KN_SETTINGS_LINK "KnOwly Settings.lnk"
!define KN_SETTINGS_ICON "$INSTDIR\resources\app.asar.unpacked\assets\icons\settings-app.ico"

; Always per user: no "for me / for all users" page, no administrator rights.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Language strings: after the languages are loaded (customHeader runs after addLangs)
!macro customHeader
  LangString KN_WELCOME_TITLE ${LANG_UKRAINIAN} "Встановлення KnOwly"
  LangString KN_WELCOME_TITLE ${LANG_ENGLISH} "Install KnOwly"
  LangString KN_WELCOME_TITLE ${LANG_RUSSIAN} "Установка KnOwly"
  LangString KN_WELCOME_TEXT ${LANG_UKRAINIAN} "KnOwly — AI-помічник для навчання: панель поверх усіх вікон відповідає на питання з ваших конспектів текстом, голосом і за скріншотом.$\r$\n$\r$\nВстановлення займе менше хвилини й не потребує прав адміністратора. Ваші налаштування, ключі та конспекти зберігаються окремо, тож оновлення й видалення їх не зачіпають.$\r$\n$\r$\nНатисніть «Далі», щоб продовжити."
  LangString KN_WELCOME_TEXT ${LANG_ENGLISH} "KnOwly is an AI study helper: a bar on top of all windows that answers questions from your notes by text, voice and screenshot.$\r$\n$\r$\nInstalling takes less than a minute and needs no administrator rights. Your settings, keys and notes are stored separately, so updating or uninstalling never touches them.$\r$\n$\r$\nClick Next to continue."
  LangString KN_WELCOME_TEXT ${LANG_RUSSIAN} "KnOwly — AI-помощник для учёбы: панель поверх всех окон отвечает на вопросы по вашим конспектам текстом, голосом и по скриншоту.$\r$\n$\r$\nУстановка займёт меньше минуты и не требует прав администратора. Ваши настройки, ключи и конспекты хранятся отдельно, поэтому обновление и удаление их не затрагивают.$\r$\n$\r$\nНажмите «Далее», чтобы продолжить."
  LangString KN_OPTIONS_TITLE ${LANG_UKRAINIAN} "Ярлики"
  LangString KN_OPTIONS_TITLE ${LANG_ENGLISH} "Shortcuts"
  LangString KN_OPTIONS_TITLE ${LANG_RUSSIAN} "Ярлыки"
  LangString KN_OPTIONS_SUB ${LANG_UKRAINIAN} "Що додати на робочий стіл"
  LangString KN_OPTIONS_SUB ${LANG_ENGLISH} "What to put on the desktop"
  LangString KN_OPTIONS_SUB ${LANG_RUSSIAN} "Что добавить на рабочий стол"
  LangString KN_OPTIONS_INFO ${LANG_UKRAINIAN} "KnOwly — сама панель-помічник. KnOwly Settings — окрема програма налаштувань (ключі ШІ, моделі, слухання, конспекти, вигляд). В меню «Пуск» з'являться обидві."
  LangString KN_OPTIONS_INFO ${LANG_ENGLISH} "KnOwly is the helper bar itself. KnOwly Settings is a separate settings app (AI keys, models, listening, notes, look). Both appear in the Start menu."
  LangString KN_OPTIONS_INFO ${LANG_RUSSIAN} "KnOwly — сама панель-помощник. KnOwly Settings — отдельная программа настроек (ключи ИИ, модели, прослушивание, конспекты, вид). В меню «Пуск» появятся обе."
  LangString KN_DESKTOP_MAIN ${LANG_UKRAINIAN} "Ярлик «KnOwly» на робочому столі"
  LangString KN_DESKTOP_MAIN ${LANG_ENGLISH} "«KnOwly» shortcut on the desktop"
  LangString KN_DESKTOP_MAIN ${LANG_RUSSIAN} "Ярлык «KnOwly» на рабочем столе"
  LangString KN_DESKTOP_SETTINGS ${LANG_UKRAINIAN} "Ярлик «KnOwly Settings» (налаштування) на робочому столі"
  LangString KN_DESKTOP_SETTINGS ${LANG_ENGLISH} "«KnOwly Settings» (settings) shortcut on the desktop"
  LangString KN_DESKTOP_SETTINGS ${LANG_RUSSIAN} "Ярлык «KnOwly Settings» (настройки) на рабочем столе"
  LangString KN_FINISH_TITLE ${LANG_UKRAINIAN} "KnOwly встановлено"
  LangString KN_FINISH_TITLE ${LANG_ENGLISH} "KnOwly is installed"
  LangString KN_FINISH_TITLE ${LANG_RUSSIAN} "KnOwly установлен"
  LangString KN_FINISH_TEXT ${LANG_UKRAINIAN} "Панель KnOwly з'являється вгорі екрана. Щоб вона відповідала, потрібен ключ сервісу ШІ (наприклад, безкоштовний ключ Gemini): короткий тур у KnOwly Settings покаже, куди його вставити."
  LangString KN_FINISH_TEXT ${LANG_ENGLISH} "The KnOwly bar appears at the top of the screen. To answer, it needs an AI service key (for example a free Gemini key): a short tour in KnOwly Settings shows where to paste it."
  LangString KN_FINISH_TEXT ${LANG_RUSSIAN} "Панель KnOwly появляется вверху экрана. Чтобы она отвечала, нужен ключ сервиса ИИ (например, бесплатный ключ Gemini): короткий тур в KnOwly Settings покажет, куда его вставить."
  LangString KN_FINISH_RUN ${LANG_UKRAINIAN} "Запустити KnOwly"
  LangString KN_FINISH_RUN ${LANG_ENGLISH} "Start KnOwly"
  LangString KN_FINISH_RUN ${LANG_RUSSIAN} "Запустить KnOwly"
  LangString KN_FINISH_SETTINGS ${LANG_UKRAINIAN} "Відкрити KnOwly Settings з коротким туром"
  LangString KN_FINISH_SETTINGS ${LANG_ENGLISH} "Open KnOwly Settings with a short tour"
  LangString KN_FINISH_SETTINGS ${LANG_RUSSIAN} "Открыть KnOwly Settings с коротким туром"
!macroend

!macro customInit
  StrCpy $KnDesktopMain ${BST_CHECKED}
  StrCpy $KnDesktopSettings ${BST_CHECKED}
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "$(KN_WELCOME_TITLE)"
  !define MUI_WELCOMEPAGE_TEXT "$(KN_WELCOME_TEXT)"
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Defined here (inside the pages part of electron-builder's script) so the
; helper macros it relies on (isUpdated) already exist.
!macro customPageAfterChangeDir
  Function KnShortcutsPage
    ${If} ${isUpdated}
      Abort ; an update keeps the shortcuts as they are
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(KN_OPTIONS_TITLE)" "$(KN_OPTIONS_SUB)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 30u "$(KN_OPTIONS_INFO)"
    Pop $0
    ${NSD_CreateCheckbox} 0 40u 100% 12u "$(KN_DESKTOP_MAIN)"
    Pop $KnCheckMain
    ${NSD_SetState} $KnCheckMain $KnDesktopMain
    ${NSD_CreateCheckbox} 0 58u 100% 12u "$(KN_DESKTOP_SETTINGS)"
    Pop $KnCheckSettings
    ${NSD_SetState} $KnCheckSettings $KnDesktopSettings
    nsDialogs::Show
  FunctionEnd

  Function KnShortcutsLeave
    ${NSD_GetState} $KnCheckMain $KnDesktopMain
    ${NSD_GetState} $KnCheckSettings $KnDesktopSettings
  FunctionEnd

  Page custom KnShortcutsPage KnShortcutsLeave
!macroend

!macro customFinishPage
  Function KnRunApp
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  FunctionEnd
  Function KnOpenSettings
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --knowly-settings --tour'
  FunctionEnd
  !define MUI_FINISHPAGE_TITLE "$(KN_FINISH_TITLE)"
  !define MUI_FINISHPAGE_TEXT "$(KN_FINISH_TEXT)"
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "$(KN_FINISH_RUN)"
  !define MUI_FINISHPAGE_RUN_FUNCTION "KnRunApp"
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "$(KN_FINISH_SETTINGS)"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION "KnOpenSettings"
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInstall
  ; KnOwly Settings in the Start menu (KnOwly itself comes from electron-builder)
  CreateShortCut "$SMPROGRAMS\${KN_SETTINGS_LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--knowly-settings" "${KN_SETTINGS_ICON}" 0
  ${If} ${isUpdated}
    ; keep the user's choice: refresh only the shortcuts that exist
    ${If} ${FileExists} "$DESKTOP\${KN_SETTINGS_LINK}"
      CreateShortCut "$DESKTOP\${KN_SETTINGS_LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--knowly-settings" "${KN_SETTINGS_ICON}" 0
    ${EndIf}
  ${Else}
    ${If} $KnDesktopMain != ${BST_CHECKED}
      Delete "$newDesktopLink"
    ${EndIf}
    ${If} $KnDesktopSettings == ${BST_CHECKED}
      CreateShortCut "$DESKTOP\${KN_SETTINGS_LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--knowly-settings" "${KN_SETTINGS_ICON}" 0
    ${EndIf}
  ${EndIf}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Delete "$DESKTOP\${KN_SETTINGS_LINK}"
    Delete "$SMPROGRAMS\${KN_SETTINGS_LINK}"
  ${EndIf}
!macroend
