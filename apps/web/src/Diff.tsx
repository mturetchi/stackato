import { useEffect, useRef } from 'react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import Worker from 'monaco-editor/editor/editor.worker.js?worker'
;(globalThis as any).MonacoEnvironment = { getWorker: () => new Worker() }
export default function Diff({
  file,
  light,
}: {
  file: { original: string; modified: string }
  light: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const original = monaco.editor.createModel(file.original)
    const modified = monaco.editor.createModel(file.modified)
    const editor = monaco.editor.createDiffEditor(host.current!, {
      theme: light ? 'vs' : 'vs-dark',
      readOnly: true,
      automaticLayout: true,
      renderSideBySide: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
    })
    editor.setModel({ original, modified })
    return () => {
      editor.dispose()
      original.dispose()
      modified.dispose()
    }
  }, [file, light])
  return <div ref={host} style={{ height: '55vh' }} />
}
