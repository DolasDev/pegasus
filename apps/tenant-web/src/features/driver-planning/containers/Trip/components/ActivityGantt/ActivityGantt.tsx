import React, { useState } from 'react'

import styles from './ActivityGantt.module.css'
import { formatDateShort } from '../../../../utils/format-date'
import { toUtcDayKey, parseDateOnly, toLocalDateOnly } from '../../../../utils/date'
import { PopoverShell } from '../../../../components/PopoverShell'
import { DatePicker } from '../../../../components/DatePicker'
import { updateActivityForTrip } from '../../../../redux/trips'
import { Button } from '../../../../components/Button'
import { HoverToolTip } from '../../../ToolTips'
import { useAppDispatch } from '../../../../redux/hooks'
import { ArrivalWindowField } from './ArrivalWindowField'
import { formatArrivalWindow } from '../../../../utils/arrival-window'

/**
 * A Gantt date column header.
 *
 * The visible label is deliberately `MM/DD` — no year, by product decision. That
 * makes two columns an exact number of years apart look identical, which is how
 * a wrong-year activity (prod has 1969 / 2000 / 2001 sentinels, plus
 * off-by-one-year rows) hides in plain sight. So the full day is carried in the
 * DOM instead: `title` for hover, `data-day` for tests and DevTools. Costs
 * nothing visually and makes a bad row diagnosable without a DB query.
 */
function ActivityHeader({ date, dayKey }: { date: string; dayKey: string | null }) {
  return (
    <div className={styles.dateHeader} title={dayKey ? dayKey.slice(0, 10) : 'Unknown'}>
      <h5 data-day={dayKey ? dayKey.slice(0, 10) : 'unknown'}>{date}</h5>
    </div>
  )
}

function datediff(first: any, second: any): number {
  // Take the difference between the dates and divide by milliseconds per day.
  // Round to nearest whole number to deal with DST.
  return Math.round((second - first) / (1000 * 60 * 60 * 24))
}

function getTotalDays(activity: any): number {
  const startDate = new Date(activity.planned_start)
  const plannedEnd = activity.planned_end ? new Date(activity.planned_end) : startDate
  return (datediff(startDate, plannedEnd) || 0) + 1
}

function getOffset(targetDay: any, days: any[]): number {
  // `days` is keyed by UTC-midnight day key (see parseActivities) — normalize
  // the lookup the same way. Matching on the raw timestamp missed whenever the
  // value carried a different time-of-day than the one that seeded the column,
  // and the -1 fallback below silently parked the bar in the first column.
  const index = days.indexOf(toUtcDayKey(targetDay))
  if (index === -1) {
    // default to offset of 0
    return 0
  }
  return index
}

export function ActivityGantt({ days, activities, orderIdToColor, reloadTrip, readOnly }: any) {
  const [selectedActivity, setSelectedActivity] = useState<any>(null)

  const dispatch = useAppDispatch()

  const onActivityClick = (activity: any) => {
    // Rejected-trip view is read-only — never open the date-edit popover (which
    // would otherwise write back to the ORIGINAL live trip's activities).
    if (readOnly) return
    setSelectedActivity(() => (selectedActivity === activity.activityId ? null : activity))
  }

  const updateActivity = async (partialActivity: any) => {
    // optimistically update
    setSelectedActivity((activity: any) => ({
      ...activity,
      ...partialActivity,
    }))
    // TODO redux patch

    /**
     * const updatedActivity = patchActit(newActivty)
     * setSelectedActivity(updatedActivity)
     */
  }
  const syncActivityDates = async () => {
    const partialActivity = {
      TripMaster_id: selectedActivity.TripMaster_id,
      planned_start: selectedActivity.newStart,
      planned_end: selectedActivity.newEnd,
    }
    await dispatch(updateActivityForTrip(selectedActivity.activityId, partialActivity) as any)
    reloadTrip()
  }

  // A window with times but no zone cannot be saved — the API rejects it, and
  // rightly: an arrival window is a local wall clock and is unusable to the
  // notification automation without the zone it is read in.
  const arrivalWindowNeedsZone = Boolean(
    (selectedActivity?.arrival_window_start || selectedActivity?.arrival_window_end) &&
    !selectedActivity?.arrival_window_tz,
  )

  const saveActivity = async () => {
    const partialActivity = {
      TripMaster_id: selectedActivity.TripMaster_id,
      estimated_date: selectedActivity.estimated_date,
      actual_date: selectedActivity.actual_date,
      is_committed: selectedActivity.is_committed,
      is_confirmed: selectedActivity.is_confirmed,
      // The three move together or not at all (the API enforces the same rule).
      // `undefined` on an untouched activity is dropped by JSON.stringify, so a
      // save that never opened the window leaves the stored one alone.
      arrival_window_start: selectedActivity.arrival_window_start,
      arrival_window_end: selectedActivity.arrival_window_end,
      arrival_window_tz: selectedActivity.arrival_window_tz,
    }
    await dispatch(updateActivityForTrip(selectedActivity.activityId, partialActivity) as any)
    reloadTrip()
  }

  // Stored values are naive UTC midnight; `new Date()` on them is the PREVIOUS
  // day anywhere west of UTC, which opened the pickers a day early. parseDateOnly
  // reads them as the local calendar day they represent.
  const etaDate = parseDateOnly(selectedActivity?.estimated_date)
  const actualDate = parseDateOnly(selectedActivity?.actual_date)
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  // `openToDate` is the calendar's initial focus month/day. When it's an
  // Invalid Date (because planned_start is null/blank/malformed for this
  // activity) react-datepicker silently snaps the focus to `maxDate`, which
  // for the Actual-Date picker is `tomorrow` — so every fresh popover was
  // landing the user on tomorrow's cell instead of the activity's window.
  // Fall back to today when planned_start can't be parsed.
  const safeStartDate = parseDateOnly(selectedActivity?.planned_start) ?? new Date()

  return (
    <>
      <div className={styles.activityGantt} data-target="activity-gantt">
        <div className={styles.header}>
          {days.map((day: any) => (
            <ActivityHeader
              key={day}
              dayKey={day}
              date={day === null ? 'Unknown' : formatDateShort(day) || ''}
            />
          ))}
        </div>
        {activities.map((activity: any) => {
          const isOrderSelected =
            selectedActivity && selectedActivity.order_num === activity.order_num
          return (
            <div
              className={styles.activityRow}
              key={activity.activityId}
              data-target="gantt-activity-row"
              data-activity-id={String(activity.activityId)}
              data-order-num={String(activity.order_num)}
              data-activity-abbr={
                activity.activityType?.abbreviation ??
                activity.activityType?.code ??
                activity.ActivityType_code
              }
            >
              <div className={styles.fakeRow}>
                {days.map((day: any, i: any) => (
                  <div key={i} className={styles.dateColumn} />
                ))}
              </div>
              <ActivityRow
                className={`${orderIdToColor[activity.order_num]} ${
                  selectedActivity && !isOrderSelected ? styles['not-selected'] : ''
                }`}
                activity={activity}
                onClick={() => onActivityClick(activity)}
                days={days}
              />
            </div>
          )
        })}

        {/** Activity popper */}
      </div>
      {/* Fixed at the viewport center, not anchored to the bar: anchored below a
          bar low on the page, the popover ran off screen. Deliberately NOT portaled
          to <body> — driver-planning styles (.pegasus-link, fonts, box-sizing) are
          scoped under .driver-planning-root and would not reach it. */}
      {selectedActivity && (
        <PopoverShell className={styles.centeredPopover} data-target="activity-popover">
          {selectedActivity.hasDateChange ? (
            <>
              <button
                className="pegasus-link"
                style={{ position: 'absolute', top: '1px', right: '2px' }}
                onClick={() => {
                  setSelectedActivity(null)
                }}
              >
                close
              </button>
              <Button
                onClick={(e: any) => {
                  syncActivityDates()
                  setSelectedActivity(null)
                }}
              >
                Update Itinerary Dates
              </Button>
            </>
          ) : (
            <>
              <button
                className="pegasus-link"
                style={{ position: 'absolute', bottom: '5px', right: '5px' }}
                disabled={arrivalWindowNeedsZone}
                title={
                  arrivalWindowNeedsZone
                    ? 'Pick the arrival window time zone before saving'
                    : undefined
                }
                onClick={() => {
                  if (arrivalWindowNeedsZone) return
                  saveActivity()
                  setSelectedActivity(null)
                }}
              >
                save
              </button>
              <button
                className="pegasus-link"
                style={{ position: 'absolute', top: '5px', right: '5px' }}
                onClick={() => {
                  setSelectedActivity(null)
                }}
              >
                close
              </button>

              {selectedActivity.activityType?.isHasETA && (
                <div className={styles.formField}>
                  <label htmlFor="estimated_date">Estimated Date</label>
                  <div>
                    <DatePicker
                      //minDate={new Date(selectedActivity.planned_start)}
                      //maxDate={new Date(selectedActivity.planned_end)}
                      name="estimated_date"
                      selected={etaDate}
                      onChange={(date: any) => {
                        // Send the calendar day, not an instant — see toLocalDateOnly.
                        updateActivity({ estimated_date: toLocalDateOnly(date) })
                      }}
                      openToDate={etaDate ? etaDate : safeStartDate}
                      isClearable={true}
                    />

                    {/*selectedActivity.estimated_date ? (
                            <span >
                            <Button
                                className={
                                  `${styles.confirmDateButton}
                                  ${selectedActivity.is_committed ? styles.confirmed : ''}`
                                }
                                onClick={
                                  () => {
                                    updateActivity({is_committed: selectedActivity.is_committed ? false : true})
                                  }
                                }
                              >
                                <HoverToolTip content='Driver has Committed?' direction="right">
                                <i className={selectedActivity.is_committed ? 'fas fa-check' : 'fas fa-question' }></i>
                                </HoverToolTip>
                              </Button>
                            </span>
                          ) : '' */}

                    {selectedActivity.estimated_date ? (
                      <span>
                        <Button
                          className={`${styles.confirmDateButton}
                                  ${selectedActivity.is_confirmed ? styles.confirmed : ''}`}
                          onClick={() => {
                            updateActivity({
                              is_confirmed: selectedActivity.is_confirmed ? false : true,
                            })
                          }}
                        >
                          <HoverToolTip content="Confirmed with Driver" direction="right">
                            <i
                              className={
                                selectedActivity.is_confirmed
                                  ? 'fas fa-flag-checkered'
                                  : 'fas fa-question'
                              }
                            ></i>
                          </HoverToolTip>
                        </Button>
                      </span>
                    ) : (
                      ''
                    )}
                  </div>
                </div>
              )}
              {selectedActivity.is_confirmed || !selectedActivity.activityType?.isHasETA ? (
                <div className={styles.formField}>
                  <label htmlFor="estimated_date">Actual Date</label>
                  <div>
                    <HoverToolTip content="Confirm Actualized Date" direction="right">
                      <DatePicker
                        //minDate={new Date(selectedActivity.planned_start)}
                        maxDate={tomorrow}
                        name="actual_date"
                        selected={actualDate}
                        onChange={(date: any) => {
                          updateActivity({ actual_date: toLocalDateOnly(date) })
                        }}
                        openToDate={actualDate ? actualDate : safeStartDate}
                      />
                    </HoverToolTip>
                  </div>
                </div>
              ) : (
                ''
              )}

              {/* Every activity can carry a window, not just the ETA-bearing
                  ones: customer service notifies the day before ANY activity. */}
              <ArrivalWindowField
                start={selectedActivity.arrival_window_start}
                end={selectedActivity.arrival_window_end}
                timeZone={selectedActivity.arrival_window_tz}
                suggestedTimeZone={selectedActivity.arrival_window_tz_suggested}
                confidence={selectedActivity.arrival_window_tz_confidence}
                reason={selectedActivity.arrival_window_tz_reason}
                windowDate={selectedActivity.arrival_window_date}
                zoneLabel={selectedActivity.arrival_window_tz_label}
                onChange={updateActivity}
              />
            </>
          )}
        </PopoverShell>
      )}
    </>
  )
}

function getFormattedWeight(weight: any): string {
  if (typeof weight === 'number') {
    return `${Math.round(weight / 1000)}k`
  }
  return 'N/A'
}

interface ActivityRowProps {
  activity: any
  onClick: () => void
  className: string
  days: any[]
}

const ActivityRow = React.forwardRef<HTMLDivElement, ActivityRowProps>(
  ({ activity, onClick, className, days }, ref) => {
    const width = 80
    const padding = 10
    const numberOfDays = getTotalDays(activity)
    const offset = getOffset(activity.planned_start, days)
    const etaDate = activity.actual_date
      ? new Date(activity.actual_date)
      : activity.estimated_date
        ? new Date(activity.estimated_date)
        : null
    const etaOffset = getOffset(etaDate, days) - offset
    const isEtaSet = !!etaDate
    const hasDateChange = activity.hasDateChange
    const newNumberOfDays = hasDateChange
      ? (datediff(activity.newStart, activity.newEnd) || 0) + 1
      : 0
    const newOffset = hasDateChange ? getOffset(activity.newStart, days) : 0

    // The window the customer was quoted, if one has been set. Shown on hover
    // rather than in the 80px-wide bar, which has no room for it.
    const arrivalWindow = formatArrivalWindow({
      start: activity.arrival_window_start,
      end: activity.arrival_window_end,
      windowDate: activity.arrival_window_date,
      zoneLabel: activity.arrival_window_tz_label,
    })
    const driverStatus = activity.actual_date
      ? `Verified Complete`
      : activity.is_confirmed
        ? `Confirmed With Driver`
        : activity.is_committed
          ? `Driver Commitment Made`
          : ''

    const innerContent = (
      <>
        <div>
          <span>
            {activity.activityType?.abbreviation}{' '}
            {`${getFormattedWeight(activity?.shipment?.pegasus_shadow?.weight || activity?.shipment?.total_est_wt)} `}
          </span>
          <HoverToolTip
            content={[driverStatus, arrivalWindow ? `Arrival ${arrivalWindow}` : '']
              .filter(Boolean)
              .join(' · ')}
            direction="right"
          >
            <i
              className={
                activity.actual_date
                  ? `fas fa-truck-moving ${styles.green}`
                  : activity.is_confirmed
                    ? `fas fa-flag-checkered ${styles.green}`
                    : activity.is_committed
                      ? `fas fa-check ${styles.green}`
                      : ''
              }
            ></i>
          </HoverToolTip>
        </div>
        <div>
          <span>{`${activity.state}`}</span>
          {arrivalWindow ? (
            <HoverToolTip content={`Arrival ${arrivalWindow}`} direction="right">
              <i className={`far fa-clock ${styles.green}`} data-target="arrival-window-set"></i>
            </HoverToolTip>
          ) : (
            <></>
          )}
        </div>
      </>
    )

    return (
      <>
        <div
          onClick={onClick}
          className={`${styles.activity} ${className}`}
          style={{
            width: width * numberOfDays + padding * 2 * (numberOfDays - 1),
            left: (width + 1 + padding * 2) * offset + padding,
          }}
        >
          {isEtaSet ? (
            <div
              ref={ref}
              className={`${styles.eta} ${className}`}
              style={{
                width: width,
                left: (width + 1 + padding * 2) * etaOffset,
              }}
            >
              {innerContent}
            </div>
          ) : (
            <div ref={ref}>{innerContent}</div>
          )}
        </div>

        {hasDateChange ? (
          <div
            onClick={onClick}
            className={`${styles.activity} ${className} ${styles['date-change']}`}
            style={{
              width: width * newNumberOfDays + padding * 2 * (newNumberOfDays - 1),
              left: (width + 1 + padding * 2) * newOffset + padding,
            }}
          >
            <div ref={ref}>
              <div>
                <span>{`New Dates!`}</span>
              </div>
            </div>
          </div>
        ) : null}
      </>
    )
  },
)
