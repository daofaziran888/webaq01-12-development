<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button
          v-if="hasCrossModules"
          class="btn"
          data-testid="toggle-cross"
          type="button"
          @click="toggleCrossPanel"
        >
          {{ showCrossPanel ? '收起' : '展开' }}关联数据
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <!-- 跨模块关联面板：领域资源在展开时才动态加载 -->
    <div v-if="showCrossPanel" class="cross-panel" data-testid="cross-panel">
      <h4>跨模块关联数据<span v-if="crossLoading" class="cross-loading">（加载中…）</span></h4>
      <div v-for="mod in crossModules" :key="mod.moduleKey + mod.label" class="cross-section">
        <h5>{{ mod.label }} ({{ mod.rows.length }} 条)</h5>
        <table v-if="mod.rows.length > 0" class="data-table compact">
          <thead>
            <tr>
              <th v-for="col in mod.columns" :key="col">{{ col }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in mod.rows.slice(0, 5)" :key="i">
              <td v-for="col in mod.columns" :key="col">{{ r[col] ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="cross-empty">暂无关联数据</p>
      </div>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th v-if="meta.key === 'patrol'">此刻可办项</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in visibleRows"
          :key="String(row.id)"
          :data-testid="`row-${row.id}`"
          :data-status="String(row.status)"
          :class="{ 'row-frozen': !availabilityOf(row).available }"
        >
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td v-if="meta.key === 'patrol'">
            <span :data-testid="`availability-${row.id}`" :class="availabilityOf(row).available ? 'tag-ok' : 'tag-block'">
              {{ availabilityOf(row).reason }}
            </span>
          </td>
          <td class="row-actions">
            <button
              v-for="action in availableActions(row)"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runActionWithSideEffect(action, row)"
            >
              {{ action }}
            </button>
            <button
              v-if="meta.key === 'device'"
              class="link"
              type="button"
              data-testid="device-review"
              @click="openDeviceReview(row)"
            >
              设备复核
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + (meta.key === 'patrol' ? 3 : 2)" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <!-- 窗口分页：DOM 中始终只保留一屏，长列表逐帧追加，单帧任务控制在 100ms 内 -->
    <div v-if="pageCount > 1" class="pager" data-testid="pager">
      <button class="btn" type="button" data-testid="prev-page" :disabled="page === 0 || rendering" @click="prevPage">
        上一屏
      </button>
      <span data-testid="page-indicator">第 {{ page + 1 }} / {{ pageCount }} 屏（每屏 {{ renderWindow }} 条）</span>
      <button
        class="btn"
        type="button"
        data-testid="next-page"
        :disabled="page >= pageCount - 1 || rendering"
        @click="nextPage"
      >
        下一屏
      </button>
    </div>

    <!-- 设备复核弹窗：展示办理依据并登记本次复核结论 -->
    <div v-if="reviewTarget" class="modal-backdrop" data-testid="review-modal">
      <form class="modal" @submit.prevent="submitDeviceReview">
        <h3>设备复核 · {{ reviewTarget.row['设备编号'] }}</h3>
        <p class="page-desc">
          校准日期 {{ reviewTarget.row['校准日期'] || '—' }} ｜ 使用资格
          <strong>{{ reviewTarget.row['使用资格'] || '合格待用' }}</strong>
        </p>
        <table v-if="reviewTarget.timeline.length" class="data-table compact">
          <thead>
            <tr><th>标样编号</th><th>核查结论</th><th>办理时间</th><th>质控员</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in reviewTarget.timeline" :key="item.calibrationId">
              <td>{{ item.calCode }}</td>
              <td :class="item.abnormal ? 'tag-block' : 'tag-ok'">{{ item.result }}</td>
              <td>{{ item.reviewedAt || '—' }}</td>
              <td>{{ item.reviewer }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="cross-empty">暂无已确认的标样核查办理依据</p>
        <label class="create-field">
          <span>本次复核结论（含「异常/不合格/偏差」将继续暂停待用）</span>
          <input v-model="reviewConclusion" data-testid="review-conclusion" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="reviewTarget = null">取消</button>
          <button class="btn primary" data-testid="submit-review" type="submit">提交复核</button>
        </div>
      </form>
    </div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span data-testid="total-count">共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="rendering" data-testid="rendering-hint" class="side-effect-note">
        正在分片渲染本屏 {{ visibleRows.length }}/{{ Math.min(renderWindow, total) }}…
      </span>
      <span v-if="sideEffectNote" class="side-effect-note">{{ sideEffectNote }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { useChunkedRows } from '@/composables/useChunkedRows'
import { loadCrossSections, type CrossSection } from '@/views/cross-sections'
import { patrolAvailability, type DeviceReview } from '@/domain/calibration-flow'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const sideEffectNote = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossPanel = ref(false)
const crossLoading = ref(false)
const crossModules = ref<CrossSection[]>([])

// 大列表窗口化渲染：逐帧追加当前屏，单次主线程任务控制在 100ms 以内
const {
  visibleRows,
  rendering,
  page,
  pageCount,
  renderWindow,
  nextPage,
  prevPage,
} = useChunkedRows(rows)

// 设备复核弹窗状态
const reviewTarget = ref<{ row: EntryRow; timeline: DeviceReview[] } | null>(null)
const reviewConclusion = ref('')

// 跨模块关联面板只对这些模块开放；领域资源在展开时才加载
const hasCrossModules = computed(() =>
  ['station', 'patrol', 'flow', 'transfer', 'handover', 'device'].includes(props.moduleKey),
)

async function toggleCrossPanel() {
  showCrossPanel.value = !showCrossPanel.value
  if (showCrossPanel.value) await refreshCrossPanel()
}

async function refreshCrossPanel() {
  crossLoading.value = true
  try {
    crossModules.value = await loadCrossSections(props.moduleKey, rows.value)
  } finally {
    crossLoading.value = false
  }
}

/** 巡检行此刻的可办项；其他模块恒为可办 */
function availabilityOf(row: EntryRow): { available: boolean; reason: string } {
  if (props.moduleKey !== 'patrol') return { available: true, reason: '可办理' }
  if (row.status === '已确认') return { available: true, reason: '巡检已完成，结果可查回' }
  return patrolAvailability(row)
}

/** 冻结/暂停的行只保留撤回类动作，避免把异常核查当作合格继续办 */
function availableActions(row: EntryRow): string[] {
  if (props.moduleKey === 'patrol' && !availabilityOf(row).available) {
    return meta.actions.filter((action) => action.startsWith('撤回'))
  }
  return meta.actions
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function openDeviceReview(row: EntryRow) {
  errorMessage.value = ''
  const device = await import('@/domain/device')
  reviewTarget.value = { row, timeline: device.reviewTimelineForDevice(row['设备编号']) }
  reviewConclusion.value = String(row['核查结论'] ?? '')
}

async function submitDeviceReview() {
  if (!reviewTarget.value) return
  const device = await import('@/domain/device')
  const result = device.reviewDevice(Number(reviewTarget.value.row.id), reviewConclusion.value.trim())
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  sideEffectNote.value = result.message
  reviewTarget.value = null
  await reload()
}

async function runActionWithSideEffect(action: string, row: EntryRow) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)

    // 跨模块副作用同样按需加载，列表首屏不拉入这些领域模块
    const note = await applyCrossModuleSideEffect(action, row)
    if (note) sideEffectNote.value = note

    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function applyCrossModuleSideEffect(action: string, row: EntryRow): Promise<string> {
  const notes: string[] = []

  // 水质记录提交确认 → 触发超标报警检查
  if (props.moduleKey === 'water' && action === '提交确认') {
    const water = await import('@/domain/water')
    const { alert } = water.submitWaterWithAlertCheck(row)
    if (alert) notes.push(`自动生成超标报警 #${alert.id}`)
  }

  // 噪声监测提交确认 → 触发噪声报警
  if (props.moduleKey === 'noise' && action === '提交确认') {
    const noise = await import('@/domain/noise')
    const alert = noise.checkNoiseAndAlert(row)
    if (alert) notes.push(`噪声超标，已生成报警 #${alert.id}`)
  }

  // 气体分析提交确认 → 触发空气质控报警
  if (props.moduleKey === 'air' && action === '提交确认') {
    const air = await import('@/domain/air')
    const alert = air.checkAirAndAlert(row)
    if (alert) notes.push(`气体超标，已生成报警 #${alert.id}`)
  }

  // 标样核查完成 → 幂等报警 + 结论回写设备台账 + 巡检冲突标记
  if (props.moduleKey === 'calibration' && action === '完成核查') {
    const calibration = await import('@/domain/calibration')
    const outcome = calibration.confirmCalibration(row)
    notes.push(outcome.message)
  }

  // 分析报告生成 → 触发审核
  if (props.moduleKey === 'lab' && action === '生成报告') {
    const lab = await import('@/domain/lab')
    const audit = lab.createAuditForLabReport(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 监测月报提交 → 触发审核
  if (props.moduleKey === 'monthly' && action === '提交月报') {
    const monthly = await import('@/domain/monthly')
    const audit = monthly.createAuditOnMonthlyConfirm(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 超标报警确认 → 生成班次交班
  if (props.moduleKey === 'alert' && action === '发出报警') {
    const alert = await import('@/domain/alert')
    const todo = alert.createHandoverOnAlertConfirm(row)
    if (todo) notes.push(`已生成交班待办 #${todo.id}`)
  }

  // 样品流转确认 → 生成标样核查建议
  if (props.moduleKey === 'transfer' && action === '提交确认') {
    const transfer = await import('@/domain/transfer')
    const cal = transfer.suggestCalibrationForSample(String(row['样品编号'] || ''))
    if (cal) notes.push(`建议标样核查 #${cal.id}`)
  }

  // 设备确认 → 检测过期生成交班
  if (props.moduleKey === 'device' && action === '提交确认') {
    const device = await import('@/domain/device')
    device.createHandoverTodoForOverdueDevice(row)
    const overdue = new Date(String(row['下次维护'] || '')).getTime() < Date.now()
    if (overdue) notes.push('设备已过期，自动生成交班待办')
  }

  // 审核不通过 → 撤回关联记录
  if (props.moduleKey === 'audit' && action === '提交审核') {
    const audit = await import('@/domain/audit')
    const { revertCount } = audit.rejectAuditAndRevert(row)
    if (revertCount > 0) notes.push(`审核不通过，已撤回 ${revertCount} 条关联记录`)
  }

  // 班次交班确认 → 生成巡检提醒
  if (props.moduleKey === 'handover' && action === '确认交班') {
    const handover = await import('@/domain/handover')
    const { message } = handover.generateHandoverPatrolReminder(row)
    notes.push(message)
  }

  return notes.join('；')
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (showCrossPanel.value) await refreshCrossPanel()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

watch(showCrossPanel, (val) => {
  if (val) void refreshCrossPanel()
})

onMounted(reload)
</script>
