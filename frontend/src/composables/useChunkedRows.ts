import { computed, ref, watch, type Ref } from 'vue'

/**
 * 大列表窗口化渲染（分页窗口 + 逐帧追加）。
 *
 * 背景：6,000 条记录若一次性或持续累积挂载，DOM 节点随帧数增长，
 * 后段每帧要 patch 上万个单元格，曾出现 163ms 的主线程长任务。
 *
 * 策略：
 * - 数据全量保留在 source 中，筛选、统计、导出不受影响；
 * - 每个窗口（页）至多 RENDER_WINDOW 行，DOM 节点数恒定，单次任务可控；
 * - 窗口内再按 CHUNK_SIZE 经 requestAnimationFrame 逐帧追加，进一步压平单帧任务；
 * - 换页只重建当前窗口，历史窗口的 DOM 已卸载，长任务稳定控制在 100ms 以内。
 */
export const CHUNK_SIZE = 25
export const RENDER_WINDOW = 200

type Scheduler = (callback: FrameRequestCallback) => number

function defaultScheduler(callback: FrameRequestCallback): number {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    return window.requestAnimationFrame(callback)
  }
  // 非浏览器环境退化为微任务分片，行为与逐帧一致
  return setTimeout(() => callback(performance.now()), 0) as unknown as number
}

// 测试可替换调度器（例如改用微任务以剔除 16ms 定时器漂移，精确测量单帧工作量）
let activeScheduler: Scheduler = defaultScheduler

export function setChunkScheduler(scheduler: Scheduler | null): void {
  activeScheduler = scheduler ?? defaultScheduler
}

export function useChunkedRows<T>(
  source: Ref<T[]>,
  chunkSize = CHUNK_SIZE,
  renderWindow = RENDER_WINDOW,
  scheduler: Scheduler = activeScheduler,
) {
  const page = ref(0)
  const renderedInPage = ref(0) // 当前页已经挂载到第几行（页内偏移）
  const rendering = ref(false)
  let frame = 0
  let generation = 0

  const pageCount = computed(() => Math.max(1, Math.ceil(source.value.length / renderWindow)))

  const pageStart = computed(() => page.value * renderWindow)

  const visibleRows = computed<T[]>(() => {
    const start = pageStart.value
    const end = Math.min(start + renderedInPage.value, source.value.length)
    return source.value.slice(start, end)
  })

  function cancel() {
    if (frame && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(frame)
    } else if (frame) {
      clearTimeout(frame)
    }
    frame = 0
  }

  /** 重建当前页：从空开始逐帧挂载该页的行 */
  function renderPage() {
    cancel()
    generation += 1
    const token = generation
    renderedInPage.value = 0
    const start = pageStart.value
    const pageSize = Math.min(renderWindow, source.value.length - start)
    if (pageSize <= 0) {
      rendering.value = false
      return
    }
    rendering.value = true
    let cursor = 0

    const step = () => {
      if (token !== generation) return // 已被新一轮渲染取代
      cursor = Math.min(cursor + chunkSize, pageSize)
      renderedInPage.value = cursor
      if (cursor < pageSize) {
        frame = scheduler(step)
      } else {
        frame = 0
        rendering.value = false
      }
    }
    frame = scheduler(step)
  }

  function goToPage(next: number) {
    const target = Math.min(Math.max(0, next), pageCount.value - 1)
    if (target === page.value && renderedInPage.value > 0) return
    page.value = target
    renderPage()
  }

  function nextPage() {
    goToPage(page.value + 1)
  }

  function prevPage() {
    goToPage(page.value - 1)
  }

  watch(
    source,
    () => {
      // 数据变化（筛选/登记/动作后刷新）：回到第一页并重建窗口
      if (page.value > pageCount.value - 1) page.value = 0
      renderPage()
    },
    { immediate: true, deep: false },
  )

  return {
    visibleRows,
    rendering,
    chunkSize,
    renderWindow,
    page,
    pageCount,
    pageStart,
    renderedInPage,
    goToPage,
    nextPage,
    prevPage,
  }
}
