import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, fontSize, spacing } from '../theme/colors'

// What the driver sees in place of a shipment's documents when the tenant has
// turned off `operations.driverDocuments` (/me/driver driverDocumentsEnabled).
// The To Do "upload document" action shows the same message.

export const DOCUMENTS_DISABLED_MESSAGE = 'Paperwork has been disabled by your organization.'

export function DocumentsDisabled() {
  return (
    <View style={styles.container} accessibilityRole="text">
      <Text style={styles.text}>{DOCUMENTS_DISABLED_MESSAGE}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { paddingVertical: spacing.xl, paddingHorizontal: spacing.md, alignItems: 'center' },
  text: { fontSize: fontSize.medium, color: colors.textSecondary, textAlign: 'center' },
})
