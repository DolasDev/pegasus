import React from 'react'
import { Alert, Share } from 'react-native'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { useRouter } from 'expo-router'
import { ActivityLaborTab, activityDateLabel } from '../../src/components/labor/ActivityLaborTab'
import { LaborService } from '../../src/services/laborService'
import type { LaborActivity } from '../../src/types/labor'

jest.mock('../../src/services/laborService', () => {
  const actual = jest.requireActual('../../src/services/laborService')
  return {
    ...actual,
    LaborService: {
      getOrderActivities: jest.fn(),
      setActivityLabor: jest.fn(),
      updateActivityLabor: jest.fn(),
      updateActivityMembers: jest.fn(),
      getSharing: jest.fn(),
      shareCrewLink: jest.fn(),
      stopSharingCrewLink: jest.fn(),
    },
  }
})

const svc = LaborService as jest.Mocked<typeof LaborService>
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
const A = '+14045550101'

const pack = (over: Partial<LaborActivity> = {}): LaborActivity => ({
  id: 11,
  orderNum: 100,
  typeCode: 'PACK',
  typeName: 'Pack',
  typeAbbreviation: 'PK',
  plannedStart: '2026-10-20',
  estimatedDate: null,
  actualDate: null,
  editable: true,
  crews: [
    {
      phone: A,
      phoneDisplay: '(404) 555-0101',
      name: 'Ace',
      nickname: null,
      displayName: 'Ace',
      inMyBook: true,
      packers: [
        { id: 'p1', firstName: 'Ana', lastName: 'Diaz', phoneDisplay: null, selected: true },
        { id: 'p2', firstName: 'Bo', lastName: 'Ruiz', phoneDisplay: null, selected: false },
      ],
    },
  ],
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  ;(useRouter as jest.Mock).mockReturnValue(router)
  svc.getSharing.mockResolvedValue(false)
})

describe('activityDateLabel', () => {
  it('prefers actual, then ETA, then planned', () => {
    expect(activityDateLabel(pack({ actualDate: '2026-10-22', estimatedDate: '2026-10-21' }))).toBe(
      'Actual 10/22/26',
    )
    expect(activityDateLabel(pack({ estimatedDate: '2026-10-21' }))).toBe('ETA 10/21/26')
    expect(activityDateLabel(pack())).toBe('Planned 10/20/26')
    expect(activityDateLabel(pack({ plannedStart: null }))).toBeNull()
  })
})

describe('ActivityLaborTab', () => {
  it('lists my activities with their crews and packer checklist', async () => {
    svc.getOrderActivities.mockResolvedValue([
      pack(),
      pack({ id: 12, typeName: 'Load', crews: [] }),
    ])
    const { findByText, getByLabelText, getByText, getAllByText } = render(
      <ActivityLaborTab orderNum={100} />,
    )
    expect(await findByText('Pack')).toBeTruthy()
    expect(svc.getOrderActivities).toHaveBeenCalledWith(100)
    expect(getByText('Load')).toBeTruthy()
    expect(getByText('No crew assigned yet.')).toBeTruthy()
    expect(getByLabelText('Ana Diaz').props.accessibilityState.checked).toBe(true)
    expect(getByLabelText('Bo Ruiz').props.accessibilityState.checked).toBe(false)
    expect(getAllByText('Assign crew')).toHaveLength(2)
  })

  it('toggles a packer by saving the whole set', async () => {
    svc.getOrderActivities.mockResolvedValue([pack()])
    const after = pack()
    after.crews[0]!.packers[1]!.selected = true
    svc.setActivityLabor.mockResolvedValue(after)
    const { findByLabelText, getByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Bo Ruiz'))
    await waitFor(() =>
      // No memberIds: a crew change leaves My crew alone.
      expect(svc.setActivityLabor).toHaveBeenCalledWith(
        11,
        [{ phone: A, packerIds: ['p1', 'p2'] }],
        undefined,
      ),
    )
    await waitFor(() =>
      expect(getByLabelText('Bo Ruiz').props.accessibilityState.checked).toBe(true),
    )
  })

  it('alerts and keeps the old state when a save fails', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    svc.getOrderActivities.mockResolvedValue([pack()])
    svc.setActivityLabor.mockRejectedValue(new Error('nope'))
    const { findByLabelText, getByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Ana Diaz'))
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Couldn’t save labor', 'nope'))
    expect(getByLabelText('Ana Diaz').props.accessibilityState.checked).toBe(true)
  })

  it('removes a crew after confirming', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.()
    })
    svc.getOrderActivities.mockResolvedValue([pack()])
    svc.setActivityLabor.mockResolvedValue(pack({ crews: [] }))
    const { findByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Remove Ace'))
    expect(alert).toHaveBeenCalled()
    await waitFor(() => expect(svc.setActivityLabor).toHaveBeenCalledWith(11, [], undefined))
  })

  it('opens the crew picker and the packer form for the activity', async () => {
    svc.getOrderActivities.mockResolvedValue([pack()])
    const { findByText, getByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByText('Assign crew'))
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/labor/assign',
      params: { activityId: '11', orderNum: '100' },
    })
    fireEvent.press(getByLabelText('Add packer to Ace'))
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/labor/packer',
      params: { phone: A, activityId: '11', orderNum: '100' },
    })
  })

  it('is read-only when the activity is not mine to edit', async () => {
    svc.getOrderActivities.mockResolvedValue([pack({ editable: false })])
    const { findByText, queryByText, queryByLabelText, getByLabelText } = render(
      <ActivityLaborTab orderNum={100} />,
    )
    expect(await findByText('Pack')).toBeTruthy()
    expect(queryByText('Assign crew')).toBeNull()
    expect(queryByLabelText('Remove Ace')).toBeNull()
    expect(queryByLabelText('Add packer to Ace')).toBeNull()
    fireEvent.press(getByLabelText('Bo Ruiz'))
    expect(svc.setActivityLabor).not.toHaveBeenCalled()
  })

  it('hides Add packer for a crew no longer in my list', async () => {
    const a = pack()
    a.crews[0]!.inMyBook = false
    svc.getOrderActivities.mockResolvedValue([a])
    const { findByText, queryByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    expect(await findByText('Pack')).toBeTruthy()
    expect(queryByLabelText('Add packer to Ace')).toBeNull()
  })

  describe('My crew', () => {
    const member = (id: string, lastName: string, over: Record<string, unknown> = {}) => ({
      id,
      firstName: 'M',
      lastName,
      phoneDisplay: null,
      everyJob: false,
      mine: true,
      selected: false,
      ...over,
    })

    it('ticks a member through a fresh read-modify-write of the activity', async () => {
      svc.getOrderActivities.mockResolvedValue([
        pack({
          myCrew: [member('m1', 'Diaz', { selected: true, everyJob: true }), member('m2', 'Ruiz')],
        }),
      ])
      svc.updateActivityMembers.mockResolvedValue(
        pack({
          myCrew: [
            member('m1', 'Diaz', { selected: true }),
            member('m2', 'Ruiz', { selected: true }),
          ],
        }),
      )
      const { findByLabelText, getByLabelText, getByText } = render(
        <ActivityLaborTab orderNum={100} />,
      )
      expect((await findByLabelText('M Diaz')).props.accessibilityState.checked).toBe(true)
      expect(getByText('Every job')).toBeTruthy()
      fireEvent.press(getByLabelText('M Ruiz'))
      await waitFor(() =>
        expect(svc.updateActivityMembers).toHaveBeenCalledWith(100, 11, expect.any(Function)),
      )
      // The change applies to whatever the server holds now, not the tab's snapshot.
      const change = svc.updateActivityMembers.mock.calls[0]![2]
      expect(change(['m1', 'auto'])).toEqual(['m1', 'auto', 'm2'])
      expect(svc.setActivityLabor).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(getByLabelText('M Ruiz').props.accessibilityState.checked).toBe(true),
      )
    })

    it('lets me untick, but not tick, someone no longer in my crew', async () => {
      svc.getOrderActivities.mockResolvedValue([
        pack({
          myCrew: [
            member('m1', 'Gone', { mine: false, selected: true }),
            member('m2', 'Other', { mine: false, selected: false }),
          ],
        }),
      ])
      const { findByLabelText, getByLabelText } = render(<ActivityLaborTab orderNum={100} />)
      expect((await findByLabelText('M Gone')).props.accessibilityState.disabled).toBe(false)
      expect(getByLabelText('M Other').props.accessibilityState.disabled).toBe(true)
    })

    it('offers Add to my crew on my activity, even with an empty crew', async () => {
      svc.getOrderActivities.mockResolvedValue([pack({ myCrew: [] })])
      const { findByText, getByLabelText } = render(<ActivityLaborTab orderNum={100} />)
      expect(await findByText('No one in your crew yet.')).toBeTruthy()
      fireEvent.press(getByLabelText('Add to my crew'))
      expect(router.push).toHaveBeenCalledWith({
        pathname: '/labor/packer',
        params: { myCrew: '1', activityId: '11', orderNum: '100' },
      })
    })

    it('is hidden from an older API and read-only on an activity not mine', async () => {
      svc.getOrderActivities.mockResolvedValue([
        pack(),
        pack({
          id: 12,
          typeName: 'Load',
          editable: false,
          myCrew: [member('m1', 'Diaz', { selected: true })],
        }),
      ])
      const { findByText, queryAllByLabelText, getByLabelText, queryByLabelText } = render(
        <ActivityLaborTab orderNum={100} />,
      )
      expect(await findByText('Load')).toBeTruthy()
      expect(queryAllByLabelText('My crew')).toHaveLength(1)
      expect(queryByLabelText('Add to my crew')).toBeNull()
      fireEvent.press(getByLabelText('M Diaz'))
      expect(svc.setActivityLabor).not.toHaveBeenCalled()
    })
  })

  it('shows an empty state and a load error', async () => {
    svc.getOrderActivities.mockResolvedValueOnce([])
    const empty = render(<ActivityLaborTab orderNum={100} />)
    expect(await empty.findByText('No activities of yours')).toBeTruthy()

    svc.getOrderActivities.mockRejectedValueOnce(new Error('The order database is unavailable'))
    const failed = render(<ActivityLaborTab orderNum={100} />)
    expect(await failed.findByText('The order database is unavailable')).toBeTruthy()
  })
})

describe('ActivityLaborTab — removed packers', () => {
  it('shows someone removed from the crew ticked and locked on a job they worked', async () => {
    const a = pack()
    a.crews[0]!.packers[0] = { ...a.crews[0]!.packers[0]!, removed: true }
    svc.getOrderActivities.mockResolvedValue([a])
    const { findByLabelText, getByText } = render(<ActivityLaborTab orderNum={100} />)
    const box = await findByLabelText('Ana Diaz')
    expect(box.props.accessibilityState).toMatchObject({ checked: true, disabled: true })
    expect(getByText('Removed')).toBeTruthy()
  })
})

describe('ActivityLaborTab — crew links', () => {
  it('hides Share when the company has no texting set up', async () => {
    svc.getOrderActivities.mockResolvedValue([pack()])
    const { findByText, queryByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    expect(await findByText('Pack')).toBeTruthy()
    await waitFor(() => expect(svc.getSharing).toHaveBeenCalled())
    expect(queryByLabelText('Share link with Ace')).toBeNull()
  })

  it('hides Share on an activity that is not mine', async () => {
    svc.getSharing.mockResolvedValue(true)
    svc.getOrderActivities.mockResolvedValue([pack({ editable: false })])
    const { findByText, queryByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    expect(await findByText('Pack')).toBeTruthy()
    await waitFor(() => expect(svc.getSharing).toHaveBeenCalled())
    expect(queryByLabelText('Share link with Ace')).toBeNull()
  })

  it('mints a link and opens the share sheet with it', async () => {
    svc.getSharing.mockResolvedValue(true)
    svc.getOrderActivities.mockResolvedValue([pack()])
    svc.shareCrewLink.mockResolvedValue({
      url: 'https://tenant.example/c/crl_abc',
      expiresAt: '2026-11-11T00:00:00Z',
    })
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' })
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.text === 'Send link')?.onPress?.()
    })
    const { findByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Share link with Ace'))
    await waitFor(() => expect(svc.shareCrewLink).toHaveBeenCalledWith(100, A))
    await waitFor(() =>
      expect(share).toHaveBeenCalledWith({
        message: expect.stringContaining('https://tenant.example/c/crl_abc'),
      }),
    )
  })

  it('stops sharing', async () => {
    svc.getSharing.mockResolvedValue(true)
    svc.getOrderActivities.mockResolvedValue([pack()])
    svc.stopSharingCrewLink.mockResolvedValue(undefined)
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.text === 'Stop sharing')?.onPress?.()
    })
    const { findByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Share link with Ace'))
    await waitFor(() => expect(svc.stopSharingCrewLink).toHaveBeenCalledWith(100, A))
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith('Link stopped', 'Ace’s link no longer works.'),
    )
  })

  it('alerts when the link cannot be minted', async () => {
    svc.getSharing.mockResolvedValue(true)
    svc.getOrderActivities.mockResolvedValue([pack()])
    svc.shareCrewLink.mockRejectedValue(new Error('no texting'))
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((title, _m, buttons) => {
      if (title === 'Share with Ace') buttons?.find((b) => b.text === 'Send link')?.onPress?.()
    })
    const { findByLabelText } = render(<ActivityLaborTab orderNum={100} />)
    fireEvent.press(await findByLabelText('Share link with Ace'))
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Couldn’t share the link', 'no texting'))
  })
})

describe('ActivityLaborTab — Pack + Load', () => {
  const load = (over: Partial<LaborActivity> = {}) =>
    pack({ id: 12, typeCode: 'LOAD', typeName: 'Load', crews: [], ...over })
  const member = (selected: boolean, mine = true) => ({
    id: 'm1',
    firstName: 'M',
    lastName: 'Diaz',
    phoneDisplay: null,
    everyJob: false,
    mine,
    selected,
  })
  const show = (...rows: LaborActivity[]) => {
    svc.getOrderActivities.mockResolvedValue(rows)
    return render(<ActivityLaborTab orderNum={100} />)
  }

  it('ticks a packer on both, putting the crew on the Load', async () => {
    svc.updateActivityLabor.mockImplementation(async (_o, id) => (id === 11 ? pack() : load()))
    const { findByLabelText } = show(pack(), load())
    fireEvent.press(await findByLabelText('Pack + Load: Bo Ruiz'))
    await waitFor(() => expect(svc.updateActivityLabor).toHaveBeenCalledTimes(2))
    const [first, second] = svc.updateActivityLabor.mock.calls
    expect([first![1], second![1]]).toEqual([11, 12])
    // Applied to what the server holds now, so nobody already there is dropped.
    expect(first![2]([{ phone: A, packerIds: ['p1'] }])).toEqual([
      { phone: A, packerIds: ['p1', 'p2'] },
    ])
    expect(second![2]([{ phone: '+1999', packerIds: ['x'] }])).toEqual([
      { phone: '+1999', packerIds: ['x'] },
      { phone: A, packerIds: ['p2'] },
    ])
  })

  it('puts the crew and its ticked packers on the Load, leaving the Pack alone', async () => {
    svc.updateActivityLabor.mockResolvedValue(load({ crews: pack().crews }))
    const { findByLabelText, queryByLabelText, getAllByText } = show(pack(), load())
    fireEvent.press(await findByLabelText('Also use for Load: Ace'))
    await waitFor(() => expect(svc.updateActivityLabor).toHaveBeenCalledTimes(1))
    const call = svc.updateActivityLabor.mock.calls[0]!
    expect(call[1]).toBe(12)
    expect(call[2]([])).toEqual([{ phone: A, packerIds: ['p1'] }])
    await waitFor(() => expect(getAllByText('On both')).toHaveLength(2))
    expect(queryByLabelText('Also use for Load: Ace')).toBeNull()
  })

  it('works from the Load too', async () => {
    const { findByLabelText } = show(pack({ crews: [] }), load({ crews: pack().crews }))
    expect(await findByLabelText('Also use for Pack: Ace')).toBeTruthy()
  })

  it('ticks a My Crew member only where they are missing', async () => {
    svc.updateActivityMembers.mockResolvedValue(load({ myCrew: [member(true)] }))
    const { findAllByLabelText } = show(
      pack({ crews: [], myCrew: [member(true)] }),
      load({ myCrew: [member(false)] }),
    )
    fireEvent.press((await findAllByLabelText('Pack + Load: M Diaz'))[0]!)
    await waitFor(() => expect(svc.updateActivityMembers).toHaveBeenCalledTimes(1))
    const call = svc.updateActivityMembers.mock.calls[0]!
    expect(call[1]).toBe(12)
    expect(call[2](['auto'])).toEqual(['auto', 'm1'])
  })

  it('names the activity that failed and re-reads what was saved', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    const saved = pack()
    saved.crews[0]!.packers[1]!.selected = true
    svc.updateActivityLabor.mockImplementation(async (_o, id) => {
      if (id === 12) throw new Error('nope')
      return saved
    })
    const { findByLabelText, getByLabelText } = show(pack(), load())
    const button = await findByLabelText('Pack + Load: Bo Ruiz')
    svc.getOrderActivities.mockResolvedValue([saved, load()])
    fireEvent.press(button)
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        'Couldn’t save labor',
        expect.stringMatching(/^Load .*nope$/),
      ),
    )
    await waitFor(() => expect(svc.getOrderActivities).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(getByLabelText('Bo Ruiz').props.accessibilityState).toEqual({
        checked: true,
        disabled: false,
      }),
    )
  })

  it.each([
    ['there is no Load', [pack()]],
    ['the Load is another driver’s', [pack(), load({ editable: false })]],
  ])('is hidden when %s', async (_name, rows) => {
    const { findByText, queryByLabelText } = show(...rows)
    expect(await findByText('Pack')).toBeTruthy()
    expect(queryByLabelText(/Pack \+ Load/)).toBeNull()
    expect(queryByLabelText(/Also use for/)).toBeNull()
  })

  it('is hidden for a removed packer, and for a crew no longer on any list', async () => {
    const gone = pack()
    gone.crews[0]!.packers[0]!.removed = true
    const first = show(gone, load())
    expect(await first.findByLabelText('Pack + Load: Bo Ruiz')).toBeTruthy()
    expect(first.queryByLabelText('Pack + Load: Ana Diaz')).toBeNull()
    first.unmount()

    const unlisted = pack()
    unlisted.crews[0]!.inMyBook = false
    const second = show(unlisted, load())
    expect(await second.findByText('Pack')).toBeTruthy()
    expect(second.queryByLabelText(/Pack \+ Load/)).toBeNull()
    expect(second.queryByLabelText(/Also use for/)).toBeNull()
  })

  it('covers every Pack and Load when there are several', async () => {
    svc.updateActivityLabor.mockImplementation(async (_o, id) => load({ id }))
    const { findByLabelText } = show(pack(), load(), load({ id: 13 }))
    fireEvent.press(await findByLabelText('Use for all packs + loads: Ace'))
    await waitFor(() =>
      expect(svc.updateActivityLabor.mock.calls.map((c) => c[1])).toEqual([12, 13]),
    )
  })
})
