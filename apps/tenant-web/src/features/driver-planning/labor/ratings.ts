import type { LaborCrew } from '@/api/queries/labor'

// How a crew's ratings read on the list and in the detail drawer. View only:
// a rating is set in the mobile app, on a crew in the person's own list.

export function myRatingLabel(crew: LaborCrew): string {
  return crew.myRating ? `${crew.myRating.stars} ★` : 'Not rated'
}

export function averageLabel(avg: LaborCrew['averageRating']): string {
  if (!avg) return 'No reviews'
  return `${avg.average.toFixed(1)} ★ · ${avg.count} review${avg.count === 1 ? '' : 's'}`
}
