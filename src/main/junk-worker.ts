import { parentPort, workerData } from 'node:worker_threads'
import type {
  JunkCategoryId,
  JunkDryCategoryResult,
  JunkDryComplete,
  JunkDryMessage,
  JunkDryProgress,
  JunkGroup,
  JunkGroupSizes
} from '@shared/types'
import { forEachLimit, sumDirSize } from './fs-utils'

interface CategoryRequest {
  id: JunkCategoryId
  paths: string[]
  groups?: JunkGroup[]
}

const { categories } = workerData as { categories: CategoryRequest[] }

function post(message: JunkDryMessage): void {
  parentPort?.postMessage(message)
}

const startedAt = Date.now()

async function main(): Promise<void> {
  try {
    const results: JunkDryCategoryResult[] = []

    for (const category of categories) {
      let bytes = 0
      let files = 0
      const groups: JunkGroupSizes = {}
      const groupOf = new Map<string, string>()
      for (const g of category.groups ?? []) {
        groups[g.id] = { bytes: 0, files: 0 }
        for (const p of g.paths) groupOf.set(p, g.id)
      }

      await forEachLimit(category.paths, 12, async (path) => {
        const sum = await sumDirSize(path)
        bytes += sum.bytes
        files += sum.files
        const gid = groupOf.get(path)
        if (gid) {
          groups[gid].bytes += sum.bytes
          groups[gid].files += sum.files
        }

        const progress: JunkDryProgress = {
          type: 'progress',
          categoryId: category.id,
          bytes,
          files,
          elapsedMs: Date.now() - startedAt,
          currentPath: path,
          ...(groupOf.size > 0 ? { groups: structuredClone(groups) } : {})
        }
        post(progress)
      })

      results.push({ id: category.id, bytes, files, elapsedMs: Date.now() - startedAt, ...(groupOf.size > 0 ? { groups } : {}) })
    }

    const complete: JunkDryComplete = {
      type: 'complete',
      categories: results,
      elapsedMs: Date.now() - startedAt
    }
    post(complete)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    post({ type: 'error', message })
  }
}

void main()
