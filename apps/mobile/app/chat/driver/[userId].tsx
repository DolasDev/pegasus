import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Stack, useLocalSearchParams } from 'expo-router'
import { ChatThreadView } from '../../../src/components/chat/ChatThreadView'
import { useChat } from '../../../src/chat/ChatContext'
import { driverRoom } from '../../../src/services/chatService'
import { colors, fontSize, spacing } from '../../../src/theme/colors'

// A driver room, full screen. For the driver it is their own room with the
// office ("Dispatch"), opened from the pinned row on Messages or a push; an
// Operations login opens other drivers' rooms from a push. Only that driver
// and Operations users can read it (plans/*/driver-chat.md); the API enforces
// it. The static `driver` segment wins over chat/[orderNum]. Pushed on the ROOT
// stack (declared in app/_layout.tsx) so iOS draws its back chevron.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default function DriverChatScreen() {
  const params = useLocalSearchParams<{ userId: string }>()
  const userId = (params.userId ?? '').toLowerCase()
  const { myUserId } = useChat()
  const mine = myUserId != null && myUserId.toLowerCase() === userId

  if (!UUID.test(userId)) {
    return (
      <SafeAreaView style={styles.centered} edges={['bottom']}>
        <Stack.Screen options={{ title: 'Chat' }} />
        <Text style={styles.text}>That chat link isn’t valid.</Text>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <Stack.Screen options={{ title: mine ? 'Dispatch' : 'Driver chat' }} />
      <View style={styles.subheader}>
        <Text style={styles.note} numberOfLines={2}>
          {mine
            ? 'Your chat with the office. Only you and dispatch can see it.'
            : 'A driver’s chat with the office. Only that driver and Operations can see it.'}
        </Text>
      </View>
      <ChatThreadView key={userId} room={driverRoom(userId)} />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.backgroundLight },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.backgroundLight,
  },
  text: { fontSize: fontSize.large, color: colors.textSecondary },
  subheader: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.background,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  note: { fontSize: fontSize.medium, color: colors.textSecondary },
})
