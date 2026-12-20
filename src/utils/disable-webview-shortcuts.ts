export const disableWebViewShortcuts = (target: Document = document) => {
  // Tauri also listens for the inspector shortcut on document during bubbling.
  const blockInspector = (event: KeyboardEvent) => {
    const inspectorChord =
      (event.ctrlKey && event.shiftKey && !event.altKey) ||
      (event.metaKey && event.altKey && !event.ctrlKey)
    if (
      event.key === 'F12' ||
      event.code === 'F12' ||
      (inspectorChord &&
        ['KeyI', 'KeyJ', 'KeyC'].includes(event.code || 'Key' + event.key.toUpperCase()))
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  const handleKeydown = (event: KeyboardEvent) => {
    const disabledShortcuts =
      ['F5', 'F7'].includes(event.key) ||
      (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) ||
      ((event.ctrlKey || event.metaKey) &&
        ['F', 'G', 'H', 'J', 'P', 'Q', 'R', 'U'].includes(
          event.key.toUpperCase(),
        ))

    if (disabledShortcuts) {
      event.preventDefault()
    }
  }

  target.addEventListener('keydown', blockInspector, { capture: true })
  target.addEventListener('keydown', handleKeydown)

  return () => {
    target.removeEventListener('keydown', blockInspector, { capture: true })
    target.removeEventListener('keydown', handleKeydown)
  }
}
