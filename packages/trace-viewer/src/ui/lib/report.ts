// Kinora addition: open a zipped Playwright HTML report (a downloaded CI artifact) and list its traces.
// The report keeps its data in a base64 zip inside index.html (upstream html-reporter `ZipReport`),
// and each trace as `data/<sha1>.zip` next to it.
import type * as zip from '@zip.js/zip.js'
// @ts-expect-error untyped entry point, same build the service worker uses
import * as zipImport from '@zip.js/zip.js/lib/zip-no-worker-inflate.js'

const zipjs = zipImport as typeof zip

export type ReportOutcome = 'unexpected' | 'flaky' | 'expected' | 'skipped'

// The parts of upstream's `HTMLReport` (html-reporter/src/types.d.ts) read here.
export interface HTMLReportSummary {
  files: {
    fileName: string
    tests: {
      testId: string
      title: string
      path: string[]
      projectName: string
      location?: { file: string, line: number }
      outcome: ReportOutcome
      results: { attachments: { name: string, contentType: string, path?: string }[] }[]
    }[]
  }[]
}

export interface ReportTrace {
  id: string
  title: string
  // Describe blocks, outermost first.
  path: string[]
  file: string
  line?: number
  project: string
  outcome: ReportOutcome
  // 0-based retry of the attempt that recorded the trace.
  retry: number
  // Several traces in one attempt (a test tracing extra contexts) are told apart by index.
  index: number
  count: number
  // Where the trace zip sits in the report, relative to index.html.
  attachmentPath: string
}

export interface ReportArchive {
  traces: ReportTrace[]
  // Attachments present in the report but not in the archive, so they cannot be opened.
  isAvailable: (trace: ReportTrace) => boolean
  extract: (trace: ReportTrace) => Promise<File>
  close: () => Promise<void>
}

const TEMPLATE_START = '<template id="playwrightReportBase64">'
const TEMPLATE_END = '</template>'
const OUTCOME_ORDER: Record<ReportOutcome, number> = { unexpected: 0, flaky: 1, expected: 2, skipped: 3 }

export function listReportTraces(report: HTMLReportSummary): ReportTrace[] {
  const traces: ReportTrace[] = []
  for (const file of report.files ?? []) {
    for (const test of file.tests ?? []) {
      // Results are in retry order: the summary has no `retry` field.
      test.results?.forEach((result, retry) => {
        const zips = (result.attachments ?? []).filter(a => a.name === 'trace' && a.path)
        zips.forEach((attachment, index) => {
          traces.push({
            id: `${test.testId}:${retry}:${index}`,
            title: test.title,
            path: test.path ?? [],
            file: test.location?.file ?? file.fileName,
            line: test.location?.line,
            project: test.projectName ?? '',
            outcome: test.outcome,
            retry,
            index,
            count: zips.length,
            attachmentPath: attachment.path!,
          })
        })
      })
    }
  }
  // Stable sort keeps the report's own order within an outcome.
  return traces.sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome])
}

// The base64 data URI of the report's data zip, or null when the page is not a Playwright report.
export function reportDataUri(html: string): string | null {
  const start = html.lastIndexOf(TEMPLATE_START)
  if (start === -1)
    return null
  const end = html.indexOf(TEMPLATE_END, start)
  const uri = html.slice(start + TEMPLATE_START.length, end === -1 ? undefined : end).trim()
  return uri.startsWith('data:application/zip;base64,') ? uri : null
}

// Joins an attachment path to the report folder; null for anything outside it (absolute URLs, `..`).
export function resolveAttachment(dir: string, path: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('/'))
    return null
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..')
      return null
    if (part && part !== '.')
      parts.push(part)
  }
  return dir + parts.join('/')
}

// Reads `file` as a zipped HTML report; null when it is something else, a trace.zip included.
export async function openReportArchive(file: Blob): Promise<ReportArchive | null> {
  const reader = new zipjs.ZipReader(new zipjs.BlobReader(file), { useWebWorkers: false })
  let entries: zip.Entry[]
  try {
    entries = await reader.getEntries()
  }
  catch {
    await reader.close()
    return null
  }
  const byName = new Map(entries.filter(e => !e.directory).map(e => [e.filename, e]))
  // The artifact is the report folder itself or a zip of it: take the shallowest index.html.
  const index = [...byName.keys()]
    .filter(name => name === 'index.html' || name.endsWith('/index.html'))
    .sort((a, b) => a.split('/').length - b.split('/').length)[0]
  const uri = index ? reportDataUri(await byName.get(index)!.getData!(new zipjs.TextWriter())) : null
  if (!index || !uri) {
    await reader.close()
    return null
  }

  try {
    const report = await readReportJson(uri)
    const dir = index.slice(0, -'index.html'.length)
    const entryOf = (trace: ReportTrace): zip.Entry | undefined => {
      const name = resolveAttachment(dir, trace.attachmentPath)
      return name ? byName.get(name) : undefined
    }
    return {
      traces: listReportTraces(report),
      isAvailable: trace => !!entryOf(trace),
      async extract(trace) {
        const entry = entryOf(trace)
        if (!entry)
          throw new Error('This trace is not in the ZIP.')
        const blob = await entry.getData!(new zipjs.BlobWriter('application/zip'))
        return new File([blob], 'trace.zip', { type: 'application/zip' })
      },
      close: () => reader.close(),
    }
  }
  catch (err) {
    await reader.close()
    throw new Error(`This looks like a Playwright HTML report, but its data could not be read: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function readReportJson(uri: string): Promise<HTMLReportSummary> {
  const reader = new zipjs.ZipReader(new zipjs.Data64URIReader(uri), { useWebWorkers: false })
  try {
    const entry = (await reader.getEntries()).find(e => e.filename === 'report.json')
    if (!entry)
      throw new Error('report.json is missing.')
    const report = JSON.parse(await entry.getData!(new zipjs.TextWriter())) as HTMLReportSummary
    if (!Array.isArray(report?.files))
      throw new TypeError('report.json lists no test files.')
    return report
  }
  finally {
    await reader.close()
  }
}
