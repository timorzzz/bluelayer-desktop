!macro NSIS_HOOK_POSTINSTALL
  Push $0
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR\Microsoft.WebView2.FixedVersionRuntime.133.0.3065.92.x64" /grant "*S-1-15-2-2:(OI)(CI)(RX)" "*S-1-15-2-1:(OI)(CI)(RX)"'
  Pop $0
  StrCmp $0 "0" +2
    DetailPrint "WebView2 runtime access check returned $0"
  Pop $0
!macroend
