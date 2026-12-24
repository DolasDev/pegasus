// Films the Automation video: the after-move survey, on the customer's phone and
// in the office.
/* global document */
import { appOrigin, film, open, shoot } from '../lib.mjs'
import { office } from './office.mjs'

const NOW = '2027-06-15T10:20:00-05:00'
const at = (d, hm) => new Date(`2027-06-${d}T${hm}:00-05:00`).toISOString()
const flow = {
  id: 'wf-1',
  tenantId: 'demo',
  name: 'post-move-survey',
  version: '1.2.0',
  visibility: 'TENANT',
  kind: 'WORKFLOW',
  createdByUserId: 'u-1',
  artifactSha256: null,
  executable: true,
  createdAt: at('01', '09:00'),
  updatedAt: at('01', '09:00'),
  manifest: {
    name: 'post-move-survey',
    version: '1.2.0',
    entryPoints: ['main'],
    description: 'Asks each customer how the move went.',
    requiredActions: ['SendSms'],
    diagram: `flowchart TD
  A[Order is delivered] --> B[Wait one day]
  B --> C[Text the customer a survey link]
  C --> D{{Answered in 3 days?}}
  D -- Yes --> E[Record the answer]
  D -- No --> F[Send one reminder]`,
  },
}
const run = (key, status, started, updated) => ({
  id: `run-${key}`,
  tenantId: 'demo',
  workflowId: flow.id,
  workflowName: flow.name,
  workflowVersion: flow.version,
  kind: 'WORKFLOW',
  status,
  correlationKey: String(key),
  input: null,
  result: null,
  errorMessage: null,
  temporalWorkflowId: null,
  temporalRunId: null,
  triggeredByUserId: null,
  triggerSource: 'EVENT',
  triggeredByTriggerId: 't-1',
  parentExecutionId: null,
  dryRun: false,
  queuedAt: started,
  startedAt: started,
  finishedAt: status === 'COMPLETED' ? updated : null,
  createdAt: started,
  updatedAt: updated,
})
const runs = [
  run(261179, 'RUNNING', at('15', '09:52'), at('15', '09:52')),
  run(261098, 'RUNNING', at('14', '16:40'), at('15', '10:00')),
  run(261131, 'RUNNING', at('14', '14:05'), at('15', '10:00')),
  run(261087, 'RUNNING', at('13', '15:30'), at('14', '10:00')),
  run(261072, 'COMPLETED', at('12', '11:15'), at('13', '18:22')),
  run(261066, 'COMPLETED', at('11', '13:48'), at('12', '12:07')),
]
const survey = {
  status: 'pending',
  title: 'How was your move?',
  definition: {
    questions: [
      {
        id: 'overall',
        type: 'rating',
        label: 'How did your crew do?',
        required: true,
        display: 'faces',
        min: 1,
        max: 5,
        scaleLabels: { 1: 'Poor', 5: 'Great' },
      },
      { id: 'again', type: 'boolean', label: 'Would you use us again?', required: true },
      { id: 'more', type: 'text', label: 'Anything else?', required: false, maxLength: 500 },
    ],
  },
}
const api = {
  '/api/v1/workflows': [flow],
  '/api/v1/workflows/wf-1': flow,
  '/api/v1/workflows/wf-1/triggers': [
    {
      id: 't-1',
      tenantId: 'demo',
      workflowId: flow.id,
      kind: 'EVENT',
      eventType: 'move.delivered',
      filter: null,
      cronExpression: null,
      enabled: true,
      dryRun: false,
      createdByUserId: 'u-1',
      createdAt: at('01', '09:00'),
      updatedAt: at('01', '09:00'),
    },
  ],
  '/api/v1/workflows/requirements-summary': { workflows: [], totalMissing: 0 },
  '/api/v1/workflow-executions': (url) => {
    const key = url.searchParams.get('correlationKey')
    const open = url.searchParams.get('open') !== 'false'
    return runs.filter((r) => (key ? r.correlationKey === key : !open || r.status === 'RUNNING'))
  },
}
const permissions = ['workflow:read']

await film(
  {
    async diagram() {
      const page = await office({ now: NOW, path: '/automations/wf-1', api, permissions })
      const node = (t) => page.locator('g.node', { hasText: t })
      await node('Send one reminder').waitFor()
      await page.waitForTimeout(500)
      await page
        .getByText('Automation diagram')
        .evaluate((n) => n.closest('main').scrollBy(0, n.getBoundingClientRect().top - 90))
      await shoot(page, 'au-diagram', {
        text: node('Text the customer'),
        all: page.locator('svg[id^="mermaid-"]'),
        first: node('Order is delivered'),
        last: node('Send one reminder'),
      })
    },
    async lookup() {
      const page = await office({ now: NOW, path: '/workflows', api, permissions })
      const row = (k) => page.getByRole('listitem').filter({ hasText: String(k) })
      await row(261087).waitFor()
      await shoot(page, 'au-list', { list: row(261098) })
      await page.locator('#wf-filter-name').selectOption(flow.name)
      await page.locator('#wf-filter-key').fill('261131')
      await page.getByRole('button', { name: 'Find' }).click()
      await row(261098).waitFor({ state: 'detached' })
      await shoot(page, 'au-found', { key: page.locator('#wf-filter-key'), row: row(261131) })
    },
    async survey() {
      const origin = await appOrigin('web')
      const page = await open({
        origin,
        viewport: { width: 432, height: 936 },
        mobile: false,
        now: NOW,
        st: {},
        permissions: {},
        answer: (_m, p) =>
          p.startsWith('/api/public/v1/feedback/')
            ? survey
            : p.endsWith('/unseen-count')
              ? 0
              : undefined,
      })
      // KNOWN APP BUG (2026-12-23): __root.tsx wraps /f/ in the staff menu. This
      // films the page as it looks without it. Do not publish before the app fix.
      await page.addInitScript(() =>
        document.addEventListener('DOMContentLoaded', () => {
          const s = document.createElement('style')
          s.textContent = 'aside,header{display:none!important}main{padding:0!important}'
          document.head.append(s)
        }),
      )
      await page.goto(`${origin}/f/k7m2`)
      const face = page.getByRole('button', { name: '5 of 5: Great' })
      await face.waitFor()
      await shoot(page, 'au-survey', { title: page.getByText('How was your move?') })
      await face.click()
      await page.getByRole('button', { name: 'Yes' }).click()
      await page.locator('#q-more').fill('Careful with the piano. Thank you!')
      await page.locator('#q-more').blur()
      await shoot(page, 'au-answered', { face })
    },
  },
  'automation.json',
)
