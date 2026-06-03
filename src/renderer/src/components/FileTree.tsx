import type { BundleFile, FileKind } from '@shared/types'
import { useStore } from '../store'

const KIND_LABEL: Record<FileKind, string> = {
  journal: 'log',
  kernel: 'kernel',
  json: 'json',
  text: 'txt',
  other: ''
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function FileTree(): JSX.Element {
  const bundle = useStore((s) => s.bundle)
  const activeFile = useStore((s) => s.activeFile)
  const selectFile = useStore((s) => s.selectFile)

  if (!bundle) {
    return <div className="filetree empty">No bundle open</div>
  }

  return (
    <div className="filetree">
      <div className="filetree-header" title={bundle.sourcePath}>
        {bundle.sourceName}
      </div>
      <ul className="filetree-list">
        {bundle.files.map((f: BundleFile) => (
          <li
            key={f.relPath}
            className={`filetree-item${f.relPath === activeFile ? ' active' : ''}`}
            onClick={() => selectFile(f.relPath)}
            title={`${f.relPath} — ${formatSize(f.size)}`}
          >
            <span className={`kind kind-${f.kind}`}>{KIND_LABEL[f.kind]}</span>
            <span className="fname">{f.name}</span>
            <span className="fsize">{formatSize(f.size)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
