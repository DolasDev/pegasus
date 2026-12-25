import React, { useEffect, useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Alert, Platform } from 'react-native'
import { useAuth } from '../src/context/AuthContext'
import { colors, fontSize, spacing, borderRadius, touchTarget } from '../src/theme/colors'
import Constants from 'expo-constants'
import * as WebBrowser from 'expo-web-browser'
import {
  loadPushRegistrationState,
  type PushRegistrationState,
} from '../src/services/pushNotifications'
import { usePermission } from '../src/hooks/usePermission'
import { needsFix, type PermissionKind, type PermissionState } from '../src/services/permissions'
import { fixLabel, fixPermission } from '../src/components/PermissionPrompt'

/**
 * The published privacy policy — the same URL registered with the App Store and
 * Google Play, served as a static page by the tenant web app.
 *
 * Hard-coded to production on purpose: the store listings point at exactly one
 * address, and a staging build opening a staging copy would let the two drift.
 * One canonical document, one URL.
 */
const PRIVACY_POLICY_URL = 'https://pegasus.dolas.dev/privacy.html'

const GEONAMES_URL = 'https://www.geonames.org/'

/**
 * "1.0.0 (13)" — the marketing version plus the build number that actually
 * distinguishes two installs.
 *
 * `expoConfig.version` (app.json) only changes when bumped by hand — Apple
 * closes a version's TestFlight train once it is approved — and the row used to
 * sit next to a hard-coded "Preview", so there was no way to tell which build
 * was on a device — the question that matters every time a fix ships to closed
 * testing. `nativeBuildVersion` is the EAS-incremented Android versionCode.
 * It's deprecated on expo-constants in favour of expo-application; kept here
 * deliberately to avoid adding a native module, and it still resolves on
 * SDK 55. Migrate if it ever returns null.
 */
function versionLabel(): string {
  const version = Constants.expoConfig?.version ?? '1.0.0'
  const build = Constants.nativeBuildVersion
  return build ? `${version} (${build})` : version
}

/** One-line, human-readable rendering of the last push-registration outcome. */
function describePushState(s: PushRegistrationState): string {
  switch (s.status) {
    case 'registered':
      return 'Registered'
    case 'skipped':
      // A permission skip still registers the device (so dispatch can see
      // notifications are off) — it just can't show anything.
      return s.permission ? `Off — ${s.reason}` : `Not registered — ${s.reason}`
    case 'failed':
      return `Failed — ${s.reason}`
    default:
      return 'Not registered yet'
  }
}

function describePermission(state: PermissionState | null): string {
  switch (state) {
    case 'granted':
      return 'Allowed'
    case 'limited':
      return 'Limited'
    case 'askable':
      return 'Not allowed yet'
    case 'blocked':
      return 'Off'
    case 'channelOff':
      return 'Off (category)'
    default:
      return '…'
  }
}

/**
 * One permission: its live OS state plus the fix that works on this platform
 * (prompt while the OS can, else Settings). Hidden where it doesn't apply.
 */
function PermissionRow({
  kind,
  label,
  why,
  accountKey,
  onChanged,
}: {
  kind: PermissionKind
  label: string
  why: string
  accountKey: string
  onChanged?: () => void
}) {
  const { state, setState } = usePermission(kind)
  if (state === 'notApplicable') return null
  const fix = async () => {
    if (!state) return
    setState(await fixPermission(kind, state, accountKey))
    onChanged?.()
  }
  return (
    <View style={styles.permRow}>
      <View style={styles.permText}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={styles.permWhy}>{why}</Text>
      </View>
      <View style={styles.permRight}>
        <Text
          style={[styles.permStatus, state && needsFix(state) ? styles.permOff : null]}
          accessibilityLabel={`${label}: ${describePermission(state)}`}
        >
          {describePermission(state)}
        </Text>
        {state && needsFix(state) ? (
          <TouchableOpacity onPress={() => void fix()} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.permFix}>{fixLabel(state)}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  )
}

export default function SettingsScreen() {
  const { session, logout } = useAuth()

  // Push registration fails silently by design (it must never break startup),
  // which previously left no way to tell a working device from a broken one
  // without pulling logs off the handset. Surfacing the last outcome here makes
  // it self-diagnosable.
  const [pushState, setPushState] = useState<PushRegistrationState>({ status: 'unknown' })
  const reloadPushState = () => loadPushRegistrationState().then(setPushState)
  useEffect(() => {
    let active = true
    loadPushRegistrationState().then((s) => {
      if (active) setPushState(s)
    })
    return () => {
      active = false
    }
  }, [])
  const accountKey = session?.email ?? ''

  const handleLogout = () => {
    Alert.alert('Log Out', 'Are you sure you want to log out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log Out',
        style: 'destructive',
        onPress: logout,
      },
    ])
  }

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account',
      'Account deletion is not available in this demo version. Contact your administrator for account management.',
      [{ text: 'OK' }],
    )
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>DRIVER PROFILE</Text>
        <View style={styles.profileCard}>
          <View style={styles.profileRow}>
            <Text style={styles.label}>Email</Text>
            <Text style={styles.value}>{session?.email ?? '—'}</Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.profileRow}>
            <Text style={styles.label}>Role</Text>
            <Text style={styles.value}>{session?.role ?? '—'}</Text>
          </View>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>PERMISSIONS</Text>
        <View style={styles.infoCard}>
          <PermissionRow
            kind="notifications"
            label="Notifications"
            why="Trip assignments, chat, and blocked-task alerts"
            accountKey={accountKey}
            onChanged={() => void reloadPushState()}
          />
          {/* On Android only Take photo in chat needs it, and that asks for itself. */}
          {Platform.OS === 'ios' ? (
            <PermissionRow
              kind="camera"
              label="Camera"
              why="Scanning documents and taking chat photos"
              accountKey={accountKey}
            />
          ) : null}
          <PermissionRow
            kind="contacts"
            label="Contacts"
            why="Importing crews into Labor (only those you pick)"
            accountKey={accountKey}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>APP INFORMATION</Text>
        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Version</Text>
            <Text style={styles.infoValue}>{versionLabel()}</Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Environment</Text>
            <Text style={styles.infoValue}>{process.env.EXPO_PUBLIC_ENV ?? 'development'}</Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Notifications</Text>
            <Text style={styles.infoValue}>{describePushState(pushState)}</Text>
          </View>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>LEGAL</Text>
        <TouchableOpacity
          style={styles.linkButton}
          onPress={() => {
            void WebBrowser.openBrowserAsync(PRIVACY_POLICY_URL)
          }}
        >
          <Text style={styles.linkText}>Privacy Policy</Text>
          <Text style={styles.arrow}>→</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.linkButton}
          onPress={() =>
            Alert.alert('Terms of Service', 'Terms of service content would be displayed here.')
          }
        >
          <Text style={styles.linkText}>Terms of Service</Text>
          <Text style={styles.arrow}>→</Text>
        </TouchableOpacity>
        {/* Required by CC BY 4.0 — the Labor search's city and Canadian postal-code
            locations come from GeoNames (scripts/generate-geo-places.ts). */}
        <TouchableOpacity
          style={styles.linkButton}
          onPress={() => {
            void WebBrowser.openBrowserAsync(GEONAMES_URL)
          }}
        >
          <Text style={styles.linkText}>Place data © GeoNames (CC BY 4.0)</Text>
          <Text style={styles.arrow}>→</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>ACCOUNT ACTIONS</Text>
        <TouchableOpacity style={styles.logoutButton} onPress={handleLogout} activeOpacity={0.8}>
          <Text style={styles.logoutText}>LOG OUT</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.deleteButton}
          onPress={handleDeleteAccount}
          activeOpacity={0.8}
        >
          <Text style={styles.deleteText}>DELETE ACCOUNT</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.backgroundLight,
  },
  content: {
    padding: spacing.md,
  },
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textSecondary,
    marginBottom: spacing.md,
    letterSpacing: 1,
  },
  profileCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
  },
  profileRow: {
    paddingVertical: spacing.md,
  },
  label: {
    fontSize: fontSize.medium,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
    fontWeight: '600',
  },
  value: {
    fontSize: fontSize.large,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  infoCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.large,
    padding: spacing.lg,
    borderWidth: 2,
    borderColor: colors.border,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  infoLabel: {
    fontSize: fontSize.large,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  infoValue: {
    fontSize: fontSize.large,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  permRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  permText: { flex: 1, paddingRight: spacing.md },
  permWhy: { fontSize: fontSize.small, color: colors.textSecondary, marginTop: spacing.xs },
  permRight: { alignItems: 'flex-end' },
  permStatus: { fontSize: fontSize.medium, color: colors.textPrimary, fontWeight: '600' },
  permOff: { color: colors.error },
  permFix: {
    fontSize: fontSize.medium,
    color: colors.primary,
    fontWeight: '700',
    marginTop: spacing.xs,
  },
  linkButton: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.medium,
    padding: spacing.lg,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
    minHeight: touchTarget.minHeight,
    borderWidth: 2,
    borderColor: colors.border,
  },
  linkText: {
    fontSize: fontSize.large,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  arrow: {
    fontSize: fontSize.xlarge,
    color: colors.primary,
    fontWeight: '700',
  },
  logoutButton: {
    backgroundColor: colors.primary,
    borderRadius: borderRadius.medium,
    padding: spacing.lg,
    alignItems: 'center',
    marginBottom: spacing.md,
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
  },
  logoutText: {
    fontSize: fontSize.xlarge,
    fontWeight: '700',
    color: colors.textLight,
    letterSpacing: 1,
  },
  deleteButton: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.medium,
    padding: spacing.lg,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: colors.error,
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
  },
  deleteText: {
    fontSize: fontSize.large,
    fontWeight: '700',
    color: colors.error,
    letterSpacing: 1,
  },
})
