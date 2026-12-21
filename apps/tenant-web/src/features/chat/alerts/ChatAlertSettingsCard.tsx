import { useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  desktopPermission,
  enableDesktopAlerts,
  setChatAlertSettings,
  useChatAlertSettings,
} from './settings'

/** Sound and desktop notifications for new chat messages, in this browser. */
export function ChatAlertSettingsCard() {
  const settings = useChatAlertSettings()
  const [permission, setPermission] = useState(desktopPermission)
  const usable = permission === 'default' || permission === 'granted'

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Chat alerts in this browser</CardTitle>
        <CardDescription>
          For new messages in conversations you follow, while Pegasus is open. Muted conversations
          alert you only when you’re mentioned.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.sound}
            onChange={(e) => setChatAlertSettings({ sound: e.target.checked })}
          />
          Play a sound
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.desktop && permission === 'granted'}
            disabled={!usable}
            onChange={(e) => {
              if (e.target.checked) void enableDesktopAlerts().then(setPermission)
              else setChatAlertSettings({ desktop: false })
            }}
          />
          Show desktop notifications when I’m in another tab or program
        </label>
        {permission === 'denied' && (
          <p className="text-xs text-muted-foreground">
            Your browser is blocking notifications from Pegasus. Allow them in the browser’s site
            settings, then reload this page.
          </p>
        )}
        {permission === 'unsupported' && (
          <p className="text-xs text-muted-foreground">
            This browser doesn’t support desktop notifications.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

/** The Messages page's one-time offer, until it is accepted, refused or dismissed. */
export function DesktopAlertsPrompt() {
  const settings = useChatAlertSettings()
  const [permission, setPermission] = useState(desktopPermission)
  if (settings.desktop || settings.promptDismissed || permission !== 'default') return null

  return (
    <div className="flex items-center gap-3 border-b bg-muted/40 px-3 py-2 text-xs">
      <span className="flex-1">Get desktop notifications for new messages?</span>
      <button
        type="button"
        className="font-medium text-primary hover:underline"
        onClick={() => void enableDesktopAlerts().then(setPermission)}
      >
        Turn on
      </button>
      <button
        type="button"
        className="text-muted-foreground hover:underline"
        onClick={() => setChatAlertSettings({ promptDismissed: true })}
      >
        Not now
      </button>
    </div>
  )
}
