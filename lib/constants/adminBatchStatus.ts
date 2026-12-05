export const ADMIN_BATCH_STATUS = {
  Submitted: { label: '未审核', color: 'primary' },
  Reviewed: { label: '已审核', color: 'success' },
  Published: { label: '已同步', color: 'secondary' },
  Draft: { label: '草稿', color: 'default' },
} as const

export type BatchDisplayStatus = keyof typeof ADMIN_BATCH_STATUS

export function normalizePublicBatchFilter(status: string): BatchDisplayStatus | 'all' {
  if (status === 'Approved' || status === 'Rejected') return 'Reviewed'
  if (status === 'Draft' || status === 'Submitted' || status === 'Reviewed' || status === 'Published') return status
  return 'all'
}

export function normalizeAdminBatchFilter(status: string): Exclude<keyof typeof ADMIN_BATCH_STATUS, 'Draft'> {
  if (status === 'Approved' || status === 'Rejected' || status === 'Reviewed') return 'Reviewed'
  if (status === 'Published') return 'Published'
  return 'Submitted'
}
