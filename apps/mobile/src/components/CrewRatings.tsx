import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { StarRating } from './StarRating'
import type { LaborAverageRating, LaborCrew } from '../types/labor'
import { colors, fontSize, spacing } from '../theme/colors'

// ---------------------------------------------------------------------------
// A crew's ratings: mine, my company's average and every company's average,
// the averages always with their review count. `CrewRatings` is the compact
// block on a list card; the crew screen has its own star picker for "mine" and
// uses `CrewAverages` under it.
// ---------------------------------------------------------------------------

type Averages = Pick<LaborCrew, 'companyAverageRating' | 'averageRating'>

const reviews = (count: number) => `${count} review${count === 1 ? '' : 's'}`

export function RatingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      {typeof children === 'string' ? <Text style={styles.value}>{children}</Text> : children}
    </View>
  )
}

function AverageRows({
  crew,
  companyLabel,
  format,
}: {
  crew: Averages
  companyLabel: string
  format: (avg: LaborAverageRating) => string
}) {
  const text = (avg: LaborAverageRating | null) => (avg ? format(avg) : 'No reviews')
  return (
    <>
      {/* An older API doesn't send it, which is not the same as "No reviews". */}
      {crew.companyAverageRating !== undefined ? (
        <RatingRow label={companyLabel}>{text(crew.companyAverageRating)}</RatingRow>
      ) : null}
      <RatingRow label="All companies">{text(crew.averageRating)}</RatingRow>
    </>
  )
}

export function CrewRatings({ crew }: { crew: LaborCrew }) {
  return (
    <View style={styles.block}>
      <RatingRow label="Mine">
        <StarRating value={crew.myRating?.stars ?? null} />
      </RatingRow>
      <AverageRows
        crew={crew}
        companyLabel="Company"
        format={(a) => `${a.average.toFixed(1)} (${reviews(a.count)})`}
      />
    </View>
  )
}

export function CrewAverages({ crew }: { crew: Averages }) {
  return (
    <View style={styles.block}>
      <AverageRows
        crew={crew}
        companyLabel="Company average"
        format={(a) => `${a.average.toFixed(1)} ★ · ${reviews(a.count)}`}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  block: { marginTop: spacing.sm, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: fontSize.small, color: colors.textSecondary },
  value: { fontSize: fontSize.small, fontWeight: '700', color: colors.textPrimary },
})
