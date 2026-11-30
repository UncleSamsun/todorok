import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { activity, planner } from '@todorok/api-client'
import {
  addDays,
  addMonths,
  monthDays,
  seoulToday,
  weekDays,
} from '@todorok/client-domain'
import { useAuth } from '../auth/AuthProvider'
import { WeekCalendar } from './WeekCalendar'
import { MonthCalendar } from './MonthCalendar'
import { QuickAdd } from './QuickAdd'
import { TaskGroups } from './TaskGroups'
import { TaskEditor } from './TaskEditor'
import { SeriesEditor } from './SeriesEditor'
import { TaskRepeatEditor } from './TaskRepeatEditor'
import { StickyNote } from './StickyNote'
import { ActivityReturnStatus } from '../activity/ActivityReturnStatus'
import type { Task } from './model'
import { useRecordTemplates } from '../study/useStudyTemplates'
import { requestFailure } from '../activity/requestFailure'
import { apiBasePath } from '../../app/api-base'
const apiDate = (value: string) => value
export function TodayPage() {
  const { session, state } = useAuth(),
    queries = useQueryClient(),
    navigate = useNavigate()
  const api = useMemo(() => {
    const config = new planner.Configuration({
      basePath: apiBasePath('planner'),
      fetchApi: session.fetch,
    })
    return {
      tasks: new planner.TaskApi(config),
      calendar: new planner.CalendarApi(config),
      series: new planner.SeriesApi(config),
      notes: new planner.NoteApi(config),
      templates: new activity.TemplateApi(new activity.Configuration({ basePath: apiBasePath('activity'), fetchApi: session.fetch })),
    }
  }, [session])
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get('date') ?? seoulToday()),
    [view, setView] = useState(() => {
      try {
        return localStorage.getItem('todorok.calendar-view') === 'month'
          ? 'month'
          : 'week'
      } catch {
        return 'week'
      }
    })
  const [adding, setAdding] = useState<planner.TaskType | null>(() => {
      const value = new URLSearchParams(location.search).get('add')
      return Object.values(planner.TaskType).includes(value as planner.TaskType) ? value as planner.TaskType : null
    }),
    [editing, setEditing] = useState<Readonly<Task> | null>(null),
    [editingSeries, setEditingSeries] =
      useState<Readonly<planner.SeriesResponse> | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [addUncertain, setAddUncertain] = useState(false)
  const [templateConflict, setTemplateConflict] = useState(false)
  const [editMode, setEditMode] = useState<'task' | 'repeat' | 'memo'>('task')
  const [addRejection, setAddRejection] = useState(0)
  const addRequest = useRef<(() => Promise<unknown>) | null>(null)
  const editorSlot = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (adding) editorSlot.current?.scrollIntoView?.({ block: 'nearest' })
  }, [adding, editing?.taskId])
  const [today, setToday] = useState(seoulToday)
  const [rolloverEpoch, setRolloverEpoch] = useState(0)
  const [rolloverState, setRolloverState] = useState<
    'pending' | 'ready' | 'error'
  >('pending')
  useEffect(() => {
    let cancelled = false
    void api.tasks
      .rolloverTasks()
      .then(async (result) => {
        if (!result.today) throw new Error('Missing server date')
        if (cancelled) return
        setToday(result.today)
        if (!new URLSearchParams(location.search).has('date')) setSelected(result.today)
        await queries.invalidateQueries({ queryKey: ['calendar'] })
        await queries.invalidateQueries({ queryKey: ['task'] })
        if (!cancelled) setRolloverState('ready')
      })
      .catch(() => {
        if (!cancelled) setRolloverState('error')
      })
    return () => {
      cancelled = true
    }
  }, [api, queries, rolloverEpoch])
  const ready =
    rolloverState === 'ready' ||
    (rolloverState === 'error' && selected !== today)
  function enterToday() {
    setSelected(today)
    setAdding(null)
    setEditing(null)
    setError('')
    setRolloverState('pending')
    setRolloverEpoch((n) => n + 1)
  }
  const days = view === 'week' ? weekDays(selected) : monthDays(selected),
    from = days[0]!,
    to = days[days.length - 1]!
  const range = useQuery({
    queryKey: ['calendar', 'range', from, to],
    enabled: ready,
    queryFn: ({ signal }) =>
      api.calendar.getCalendarSummary(
        { from: apiDate(from), to: apiDate(to) },
        { signal },
      ),
  })
  const detail = useQuery({
    queryKey: ['calendar', 'day', selected],
    enabled: ready,
    queryFn: ({ signal }) =>
      api.calendar.getDayDetail({ date: apiDate(selected) }, { signal }),
  })
  const templateType = adding === planner.TaskType.Workout
    ? [activity.TemplateDomain.Workout, activity.TemplateKind.FreeWorkout] as const
    : adding === planner.TaskType.Climbing
      ? [activity.TemplateDomain.Climbing, activity.TemplateKind.ClimbingSession] as const
    : [activity.TemplateDomain.Study, activity.TemplateKind.StudyCategory] as const
  const recordTemplates = useRecordTemplates(api.templates, state.userId, templateType[0], templateType[1], false, adding === planner.TaskType.Study || adding === planner.TaskType.Workout || adding === planner.TaskType.Climbing)
  const hangboardTemplates = useRecordTemplates(api.templates, state.userId, activity.TemplateDomain.Climbing, activity.TemplateKind.FreeHangboard, false, adding === planner.TaskType.Climbing)
  const availableTemplates = [...(recordTemplates.data?.pages.flatMap((page) => page.items) ?? []), ...(adding === planner.TaskType.Climbing ? hangboardTemplates.data?.pages.flatMap((page) => page.items) ?? [] : [])]
  const summaries = new Map(range.data?.days?.map((d) => [d.date, d]))
  function select(date: string) {
    if (rolloverState === 'pending') return
    if (date === today) {
      enterToday()
      return
    }
    setSelected(date)
    setAdding(null)
    setEditing(null)
    setError('')
  }
  function changeView(value: string) {
    setView(value)
    try {
      localStorage.setItem('todorok.calendar-view', value)
    } catch {
      /* optional device preference */
    }
  }
  async function mutate(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      setAdding(null)
      setEditing(null)
      await queries.invalidateQueries({ queryKey: ['calendar'] })
      await queries.invalidateQueries({ queryKey: ['task'] })
      return true
    } catch {
      setError(
        '저장하지 못했습니다. 연결이나 변경된 내용을 확인한 뒤 다시 시도해 주세요.',
      )
      return false
    } finally {
      setBusy(false)
    }
  }
  async function createSchedule(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const request = addUncertain && addRequest.current ? addRequest.current : action
      addRequest.current = request
      await request()
      setAdding(null)
      setAddUncertain(false)
      addRequest.current = null
      await queries.invalidateQueries({ queryKey: ['calendar'] })
      await queries.invalidateQueries({ queryKey: ['task'] })
    } catch (reason) {
      const failure = await requestFailure(reason), confirmed = failure.rejected
      setAddUncertain(!confirmed)
      if (confirmed) { addRequest.current = null; setAddRejection((value) => value + 1) }
      if (failure.status === 409 && adding !== 'GENERAL' && failure.code?.startsWith('TEMPLATE_')) { setTemplateConflict(true); await recordTemplates.refetch(); if (adding === 'CLIMBING') await hangboardTemplates.refetch() }
      setError(confirmed ? '일정 입력을 확인해 주세요. 작성 중인 내용은 보존됩니다.' : '저장 결과를 확인하지 못했습니다. 같은 요청을 다시 보내 주세요.')
    } finally {
      setBusy(false)
    }
  }
  function check(task: Task) {
    if (task.taskType !== 'GENERAL' && task.status !== 'SKIPPED') {
      void navigate(`/${task.taskType.toLowerCase()}?${task.status === 'COMPLETED' ? 'completedTaskId' : 'taskId'}=${task.taskId}`)
      return
    }
    void mutate(() =>
      task.status === 'COMPLETED' || task.status === 'SKIPPED'
        ? api.tasks.reopenTask({
            taskId: task.taskId,
            versionCommand: { version: task.version },
          })
        : api.tasks.completeTask({
            taskId: task.taskId,
            versionCommand: { version: task.version },
          }),
    )
  }
  async function edit(task: Task, mode: 'task' | 'repeat' | 'memo' = 'task') {
    // Keep the draft and expected version on the same edit-session snapshot.
    // Closing the editor explicitly allows a fresh snapshot on the next open.
    if (busy) return
    setEditMode(mode)
    if (editing?.taskId === task.taskId) return
    setBusy(true)
    setError('')
    try {
      const current = await queries.fetchQuery({
        queryKey: ['task', task.taskId],
        queryFn: () => api.tasks.getTask({ taskId: task.taskId }),
        staleTime: 0,
      })
      const currentSeries = current.seriesId
        ? await api.series.getSeries({ seriesId: current.seriesId })
        : null
      setEditing(Object.freeze({ ...current }))
      setEditingSeries(currentSeries ? Object.freeze(currentSeries) : null)
      setAdding(null)
    } catch {
      setError('할 일을 불러오지 못했습니다. 다시 시도해 주세요.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="today-layout">
      <section className="calendar-panel" aria-label="달력">
        <div className="calendar-toolbar">
          <button
            aria-label="이전"
            disabled={busy}
            onClick={() =>
              select(
                view === 'week'
                  ? addDays(selected, -7)
                  : addMonths(selected, -1),
              )
            }
          >
            ‹
          </button>
          <span className="calendar-month">
            {selected.slice(0, 4)}년 {Number(selected.slice(5, 7))}월
          </span>
          <button
            aria-label="다음"
            disabled={busy}
            onClick={() =>
              select(
                view === 'week'
                  ? addDays(selected, 7)
                  : addMonths(selected, 1),
              )
            }
          >
            ›
          </button>
          <button
            disabled={busy || rolloverState === 'pending'}
            onClick={enterToday}
          >
            오늘
          </button>
          <div className="view-switch">
            {[
              ['week', '주'],
              ['month', '월'],
            ].map(([value, label]) => (
              <button
                key={value}
                aria-pressed={view === value}
                onClick={() => changeView(value!)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {range.isError ? (
          <p role="alert">
            달력을 불러오지 못했습니다.{' '}
            <button
              disabled={!ready}
              onClick={() => {
                if (ready) void range.refetch()
              }}
            >
              다시 불러오기
            </button>
          </p>
        ) : range.isPending ? (
          <p role="status">달력을 불러오는 중…</p>
        ) : null}
        {view === 'week' ? (
          <WeekCalendar
            days={days}
            selected={selected}
            summaries={summaries}
            select={(date) => !busy && select(date)}
          />
        ) : (
          <MonthCalendar
            days={days}
            selected={selected}
            summaries={summaries}
            select={(date) => !busy && select(date)}
          />
        )}
      </section>
      <section className="day-panel" aria-label="선택 날짜">
        <h2>
          <time dateTime={selected}>{selected}</time>
        </h2>
        {new URLSearchParams(location.search).get('activityId') && <ActivityReturnStatus activityId={new URLSearchParams(location.search).get('activityId')!} />}
        {rolloverState === 'pending' && (
          <p role="status">지난 할 일을 이월하는 중…</p>
        )}
        {rolloverState === 'error' && (
          <div role="alert">
            <p>지난 할 일을 이월하지 못했습니다.</p>
            <button onClick={enterToday}>이월 다시 시도</button>
          </div>
        )}
        {detail.isPending && <p role="status">할 일을 불러오는 중…</p>}
        {detail.isError && (
          <p role="alert">
            할 일을 불러오지 못했습니다.{' '}
            <button
              disabled={!ready}
              onClick={() => {
                if (ready) void detail.refetch()
              }}
            >
              다시 불러오기
            </button>
          </p>
        )}
        <TaskGroups
          adding={adding}
          addForm={<div className="task-editor-slot" ref={adding ? editorSlot : undefined}>

        {adding && (
          <QuickAdd
            inline
            initialTemplateId={new URLSearchParams(location.search).get('template') ?? ''}
            chooseProgram={key => void navigate(`/workout?program=${key}`)}
            key={`${adding}-${selected}`}
            date={selected}
            type={adding}
            busy={busy}
            uncertain={addUncertain}
            error={error}
            templates={availableTemplates}
            loadMore={recordTemplates.hasNextPage || (adding === planner.TaskType.Climbing && hangboardTemplates.hasNextPage) ? () => { if (recordTemplates.hasNextPage) void recordTemplates.fetchNextPage(); if (adding === planner.TaskType.Climbing && hangboardTemplates.hasNextPage) void hangboardTemplates.fetchNextPage() } : undefined}
            loadingMore={recordTemplates.isFetchingNextPage || hangboardTemplates.isFetchingNextPage}
            templateConflict={templateConflict}
            rejectedAttempt={addRejection}
            confirmTemplate={() => { setTemplateConflict(false); setError('') }}
            cancel={() => { setAdding(null); setAddUncertain(false); setTemplateConflict(false); addRequest.current = null }}
            save={(title, date, commandId, templateSelection, repeat, reminder) =>
              void createSchedule(() =>
                repeat
                  ? api.series.createSeries({
                      createSeriesRequest: {
                        commandId,
                        templateSelection,
                        title,
                        taskType: adding,
                        startDate: date,
                        ...repeat,
                      },
                    })
                  : api.tasks.createTask({
                      createTaskRequest: {
                        commandId,
                        templateSelection,
                        title,
                        taskType: adding,
                        scheduledDate: apiDate(date),
                        ...reminder,
                      },
                    }),
              )
            }
          />
        )}
          </div>}
          editingTaskId={editing?.taskId}
          closeEdit={() => setEditing(null)}
          editLabel={editMode === 'task' ? '일정 수정' : editMode === 'repeat' ? '반복 설정' : '메모'}
          rename={async (task,title) => Boolean(await mutate(() => api.tasks.updateTask({taskId:task.taskId,updateTaskRequest:{title,scheduledDate:task.scheduledDate,version:task.version,scheduledTime:task.scheduledTime ?? '',reminderEnabled:task.reminderEnabled ?? false}})))}
          editForm={<div className="task-editor-slot" ref={editing ? editorSlot : undefined}>
        {editing && editMode !== 'repeat' && (
          <TaskEditor
            key={`${editing.taskId}-${editMode}`}
            mode={editMode === 'memo' ? 'memo' : 'schedule'}
            task={editing}
            busy={busy}
            error={error}
            cancel={() => setEditing(null)}
            save={(title, date, note, reminder) =>
              void mutate(() =>
                api.tasks.updateTask({
                  taskId: editing.taskId,
                  updateTaskRequest: {
                    note,
                    title,
                    scheduledDate: apiDate(date),
                    version: editing.version,
                    ...reminder,
                  },
                }),
              )
            }
            remove={() =>
              void mutate(() =>
                api.tasks.deleteTask({
                  taskId: editing.taskId,
                  version: editing.version,
                }),
              )
            }
            skip={() =>
              void mutate(() =>
                api.tasks.skipTask({
                  taskId: editing.taskId,
                  versionCommand: { version: editing.version },
                }),
              )
            }
            reopen={() =>
              void mutate(() =>
                api.tasks.reopenTask({
                  taskId: editing.taskId,
                  versionCommand: { version: editing.version },
                }),
              )
            }
          />
        )}
        {editing && editMode === 'repeat' && !editingSeries && <TaskRepeatEditor
          key={editing.taskId} task={editing} busy={busy} error={error} close={() => setEditing(null)}
          save={async request => {
            setBusy(true); setError('')
            try {
              await api.series.createSeries({createSeriesRequest:request})
              setEditing(null)
              await queries.invalidateQueries({queryKey:['calendar']})
              await queries.invalidateQueries({queryKey:['task']})
            } catch (reason) {
              const failure=await requestFailure(reason)
              setError(failure.rejected ? '반복 설정을 적용하지 못했습니다. 현재 일정을 확인해 주세요.' : '저장 결과를 확인하지 못했습니다. 같은 요청을 다시 보내 주세요.')
              throw failure.rejected ? 'rejected' : 'uncertain'
            } finally { setBusy(false) }
          }} />}
        {editing && editMode === 'repeat' && editingSeries && (
          <SeriesEditor
            expanded
            close={() => setEditing(null)}
            key={`${editing.taskId}-${editingSeries.version}`}
            series={editingSeries}
            busy={busy}
            save={(request) =>
              void mutate(() =>
                api.series.updateSeries({
                  seriesId: editingSeries.seriesId,
                  updateSeriesRequest: request,
                }),
              )
            }
            archive={() =>
              void mutate(() =>
                api.series.archiveSeries({
                  seriesId: editingSeries.seriesId,
                  versionCommand: { version: editingSeries.version },
                }),
              )
            }
          />
        )}

          </div>}
          tasks={detail.data?.tasks ?? []}
          busy={busy || !ready}
          add={(type) => {
            if (!busy && ready) {
              setAdding(type)
              setAddUncertain(false)
              setTemplateConflict(false)
              addRequest.current = null
              setEditing(null)
              setError('')
            }
          }}
          check={check}
          edit={(task, mode) => void edit(task, mode)}
          remove={task => void mutate(() => api.tasks.deleteTask({ taskId: task.taskId, version: task.version }))}
        />
        <StickyNote
          key={state.generation}
          date={selected}
          api={api.notes}
          isCurrent={() =>
            session.getSnapshot().generation === state.generation
          }
        />
        {error && !adding && !editing && <p role="alert">{error}</p>}
      </section>
    </div>
  )
}
