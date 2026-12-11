import type { EditorProps } from '@monaco-editor/react'
import { lazy, Suspense } from 'react'

const Editor = lazy(async () => {
  const [{ default: Monaco }, { beforeEditorMount }] = await Promise.all([
    import('@monaco-editor/react'), import('@/services/monaco'),
  ])
  return { default: (props: EditorProps) => <Monaco {...props} beforeMount={api => {
    beforeEditorMount()
    props.beforeMount?.(api)
  }} /> }
})

export default function LazyMonaco(props: EditorProps) {
  return <Suspense fallback={null}><Editor {...props} /></Suspense>
}
