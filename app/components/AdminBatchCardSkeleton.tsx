import { Card, CardHeader, Skeleton } from '@/lib/heroui-compat'

export default function AdminBatchCardSkeleton() {
  return (
    <Card>
      <CardHeader className="flex justify-between items-start">
        <div className="flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="w-48 h-6 rounded-lg" />
            <Skeleton className="w-20 h-6 rounded-lg" />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Skeleton className="w-32 h-4 rounded-lg" />
            <Skeleton className="w-24 h-4 rounded-lg" />
            <Skeleton className="w-36 h-4 rounded-lg" />
          </div>
          <div className="flex gap-4">
            <Skeleton className="h-4 w-12 rounded-lg" />
            <Skeleton className="h-4 w-12 rounded-lg" />
          </div>
        </div>
      </CardHeader>
    </Card>
  )
}
