import type { HTMLReportSummary } from '../src/ui/lib/report'
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { listReportTraces, openReportArchive, reportDataUri, resolveAttachment } from '../src/ui/lib/report'

type Test = HTMLReportSummary['files'][number]['tests'][number]

function testCase(title: string, outcome: Test['outcome'], traces: string[][], extra: Partial<Test> = {}): Test {
  return {
    testId: title.replaceAll(' ', '-'),
    title,
    path: ['checkout'],
    projectName: 'chromium',
    location: { file: 'checkout.spec.ts', line: 3 },
    outcome,
    results: traces.map(paths => ({
      attachments: [
        { name: 'screenshot', contentType: 'image/png', path: 'data/shot.png' },
        ...paths.map(path => ({ name: 'trace', contentType: 'application/zip', path })),
      ],
    })),
    ...extra,
  }
}

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  for (const [name, content] of Object.entries(files))
    await writer.add(name, typeof content === 'string' ? new TextReader(content) : new Uint8ArrayReader(content))
  return writer.close()
}

async function reportHtml(report: unknown): Promise<string> {
  const data = await zipOf({ 'report.json': JSON.stringify(report) })
  const base64 = Buffer.from(await data.arrayBuffer()).toString('base64')
  return `<!DOCTYPE html><html><body><div id="root"></div></body></html><template id="playwrightReportBase64">data:application/zip;base64,${base64}</template>`
}

const REPORT: HTMLReportSummary = {
  files: [{
    fileName: 'checkout.spec.ts',
    tests: [
      testCase('pays with a card', 'expected', [['data/pay.zip']]),
      testCase('applies a coupon', 'unexpected', [['data/coupon-0.zip'], ['data/coupon-1.zip']]),
      testCase('opens a popup', 'flaky', [['data/popup-a.zip', 'data/popup-b.zip'], []]),
      testCase('has no trace', 'expected', [[]]),
    ],
  }],
}

describe('listReportTraces', () => {
  it('lists every trace attachment, failures first, with its retry and index', () => {
    const traces = listReportTraces(REPORT)
    expect(traces.map(t => [t.title, t.outcome, t.retry, t.index, t.count, t.attachmentPath])).toEqual([
      ['applies a coupon', 'unexpected', 0, 0, 1, 'data/coupon-0.zip'],
      ['applies a coupon', 'unexpected', 1, 0, 1, 'data/coupon-1.zip'],
      ['opens a popup', 'flaky', 0, 0, 2, 'data/popup-a.zip'],
      ['opens a popup', 'flaky', 0, 1, 2, 'data/popup-b.zip'],
      ['pays with a card', 'expected', 0, 0, 1, 'data/pay.zip'],
    ])
    expect(traces[0]).toMatchObject({ path: ['checkout'], file: 'checkout.spec.ts', line: 3, project: 'chromium' })
    expect(new Set(traces.map(t => t.id)).size).toBe(traces.length)
  })

  it('falls back to the file name when a test has no location', () => {
    const [trace] = listReportTraces({ files: [{ fileName: 'a.spec.ts', tests: [testCase('t', 'expected', [['data/t.zip']], { location: undefined })] }] })
    expect(trace).toMatchObject({ file: 'a.spec.ts', line: undefined })
  })
})

describe('reportDataUri', () => {
  it('reads the data URI out of the report template', async () => {
    expect(reportDataUri(await reportHtml(REPORT))).toMatch(/^data:application\/zip;base64,[\w+/=]+$/)
  })

  it('returns null for any other page', () => {
    expect(reportDataUri('<html><body>hello</body></html>')).toBeNull()
    expect(reportDataUri('<template id="playwrightReportBase64">nope</template>')).toBeNull()
  })
})

describe('resolveAttachment', () => {
  it('joins a relative path to the report folder', () => {
    expect(resolveAttachment('', 'data/a.zip')).toBe('data/a.zip')
    expect(resolveAttachment('playwright-report/', './data/a.zip')).toBe('playwright-report/data/a.zip')
  })

  it('refuses paths outside the report', () => {
    expect(resolveAttachment('', 'https://cdn.example.com/a.zip')).toBeNull()
    expect(resolveAttachment('', '/abs/a.zip')).toBeNull()
    expect(resolveAttachment('report/', '../a.zip')).toBeNull()
  })
})

describe('openReportArchive', () => {
  it('opens a zipped report and extracts its traces', async () => {
    const archive = await openReportArchive(await zipOf({
      'playwright-report/index.html': await reportHtml(REPORT),
      'playwright-report/data/coupon-0.zip': new Uint8Array([1, 2, 3]),
    }))
    expect(archive).not.toBeNull()
    const [first, second] = archive!.traces
    expect(archive!.isAvailable(first)).toBe(true)
    expect(archive!.isAvailable(second)).toBe(false)
    const file = await archive!.extract(first)
    expect(file.name).toBe('trace.zip')
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3])
    await expect(archive!.extract(second)).rejects.toThrow('not in the ZIP')
    await archive!.close()
  })

  it('takes the shallowest index.html', async () => {
    const archive = await openReportArchive(await zipOf({
      'data/nested/index.html': '<html>an attachment</html>',
      'index.html': await reportHtml(REPORT),
    }))
    expect(archive?.traces).toHaveLength(5)
    await archive?.close()
  })

  it('returns null for a trace.zip and for a file that is not a zip', async () => {
    expect(await openReportArchive(new Blob([await readFile(new URL('../public/fixtures/demo.zip', import.meta.url))]))).toBeNull()
    expect(await openReportArchive(await zipOf({ 'index.html': '<html>a site</html>' }))).toBeNull()
    expect(await openReportArchive(new Blob(['not a zip']))).toBeNull()
  })

  it('explains a report whose data cannot be read', async () => {
    await expect(openReportArchive(await zipOf({ 'index.html': await reportHtml({ nope: true }) })))
      .rejects
      .toThrow('Playwright HTML report, but its data could not be read: report.json lists no test files.')
  })
})
