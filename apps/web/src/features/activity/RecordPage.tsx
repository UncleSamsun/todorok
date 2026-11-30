import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { activity, planner } from '@todorok/api-client'
import { seoulToday } from '@todorok/client-domain'
import { useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../auth/AuthProvider'
import { WorkoutFields } from './WorkoutFields'
import { StudyFields } from './StudyFields'
import { ClimbingFields } from './ClimbingFields'
import { RecordTimeFields, toDate } from './RecordTimeFields'
import { SyncStatus } from './SyncStatus'
import { useRecordDraft } from './RecordDrafts'
import { refreshActivity } from './refreshActivity'
import { CompletedTaskRecord } from './CompletedTaskRecord'
import { PreviousStudyInput, sameField, TemplateChange } from './TemplateChange'
import { StudyTemplateFields, validateStudyFields } from './StudyTemplateFields'
import { CrimpTimer, type CrimpTimerRecord } from '../climbing/CrimpTimer'
import { apiBasePath } from '../../app/api-base'

const titles = { WORKOUT: '운동 기록', STUDY: '공부 기록', CLIMBING: '클라이밍 기록' } as const
const midnightSeoul = (date: string) => new Date(`${date}T00:00:00+09:00`)

type RecordType = 'WORKOUT' | 'STUDY' | 'CLIMBING'
export function RecordPage({ type }: { type: RecordType }) {
  const { session, state } = useAuth(), navigate = useNavigate(), queries = useQueryClient()
  const [params] = useSearchParams(), taskId = params.get('taskId') ?? ''
  const apis = useMemo(() => ({
    tasks: new planner.TaskApi(new planner.Configuration({ basePath: apiBasePath('planner'), fetchApi: session.fetch })),
    activities: new activity.ActivityApi(new activity.Configuration({ basePath: apiBasePath('activity'), fetchApi: session.fetch })),
    templates: new activity.TemplateApi(new activity.Configuration({ basePath: apiBasePath('activity'), fetchApi: session.fetch })),
  }), [session])
  const task = useQuery({ queryKey: ['task', taskId], enabled: Boolean(taskId), queryFn: ({ signal }) => apis.tasks.getTask({ taskId }, { signal }) })
  const recordTemplate = useQuery({ queryKey: ['record-template', state.userId, taskId], enabled: Boolean(taskId), staleTime: 0, queryFn: ({ signal }) => apis.templates.getTaskRecordTemplate({ taskId }, { signal }) })
  const { draft, update, clear } = useRecordDraft(`${type}:${taskId}`)
  const { date, note, workout, workoutFields, study, climbing, start, end, snapshot, uncertain, blocked, error } = draft
  const latestTemplate = recordTemplate.data?.linked ? recordTemplate.data.template?.currentVersion : undefined
  const programSession = type === 'WORKOUT' ? recordTemplate.data?.programSession : undefined
  const currentTemplate = draft.template ?? latestTemplate
  const templateChanged = Boolean(draft.template && latestTemplate && draft.template.templateVersion !== latestTemplate.templateVersion)
  useEffect(() => { if (latestTemplate && !draft.template) update({ template: structuredClone(latestTemplate) }) }, [latestTemplate, draft.template])
  function applyTemplate() {
    if (!currentTemplate || !latestTemplate || uncertain || busy) return
    const before = type === 'STUDY' ? study : type === 'WORKOUT' ? { fields: workoutFields } : { fields: climbing.fields }
    const kept = (before.fields ?? []).filter((input) => currentTemplate.fields.some((old) => old.fieldId === input.fieldId && latestTemplate.fields.some((next) => sameField(old, next))))
    update({ template: structuredClone(latestTemplate), previousInputs: [...(draft.previousInputs ?? []), structuredClone({ template: currentTemplate, study: before })], ...(type === 'STUDY' ? { study: { ...study, fields: kept } } : type === 'WORKOUT' ? { workoutFields: kept } : { climbing: { ...climbing, fields: kept } }), snapshot: null, error: '' })
  }
  const [saved, setSaved] = useState<activity.ActivityResponse | null>(null), [busy, setBusy] = useState(false), [timerOpen, setTimerOpen] = useState(false)
  const setError = (error: string) => update({ error })
  const attempt = useRef(0), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; attempt.current++ } }, [])
  const performedDate = date || task.data?.scheduledDate || ''
  const current = (id?: number) => mounted.current && (id === undefined || attempt.current === id) && session.getSnapshot().generation === state.generation
  function leave() { attempt.current++; void navigate(`/today?date=${task.data?.scheduledDate ?? performedDate}`) }
  function build(timer?: CrimpTimerRecord): activity.CreateActivityRequest {
    const startedAt = timer ? new Date(timer.startedAt) : toDate(performedDate, start), endedAt = timer ? new Date(timer.endedAt) : toDate(performedDate, end)
    if (Boolean(startedAt) !== Boolean(endedAt)) throw new Error('시작과 종료 시간을 모두 선택해 주세요.')
    if (startedAt && endedAt && endedAt <= startedAt) throw new Error('종료 시간은 시작 시간보다 늦어야 합니다.')
    if (currentTemplate) validateStudyFields(type === 'STUDY' ? study : type === 'WORKOUT' ? { fields: workoutFields } : { fields: climbing.fields })
    if (draft.repeatProgramWeek && !programSession?.canRepeatWeek) throw new Error('프로그램 상태가 변경되었습니다. 현재 회차를 다시 확인해 주세요.')
    return { ...(draft.repeatProgramWeek ? { repeatProgramWeek: true } : {}), commandId: timer?.commandId ?? crypto.randomUUID(), taskId, activityType: activity.ActivityType[type[0] + type.slice(1).toLowerCase() as 'Workout' | 'Study' | 'Climbing'], completionStatus: timer?.completionStatus === 'PARTIAL' ? activity.ActivityCompletionStatus.Partial : activity.ActivityCompletionStatus.Completed, performedAt: midnightSeoul(performedDate), ...(currentTemplate ? { expectedTemplateVersion: currentTemplate.templateVersion } : {}), ...(startedAt && endedAt ? { startedAt, endedAt } : {}), ...(note.trim() ? { note: note.trim() } : {}), detail: timer ? { climbing: timer.detail } : type === 'WORKOUT' ? { workout: { ...(workout.length ? { sets: workout } : {}), ...(currentTemplate ? { fields: workoutFields } : {}) } } : type === 'STUDY' ? { study } : { climbing } }
  }
  async function submit(retry = false, timer?: CrimpTimerRecord): Promise<boolean> {
    if (busy || blocked || (templateChanged && !uncertain)) return false
    setError(''); setBusy(true)
    const id = ++attempt.current
    try {
      let request: activity.CreateActivityRequest
      try { request = retry && snapshot ? snapshot : structuredClone(build(timer)) }
      catch (reason) { if (current(id)) setError(reason instanceof Error ? reason.message : '입력을 확인해 주세요.'); return false }
      update({ date: performedDate, snapshot: request, uncertain: true })
      const result = await apis.activities.createActivity({ createActivityRequest: request })
      if (!current(id)) return false
      clear(result.activityId)
      setSaved(result)
      await refreshActivity(queries, state.userId, result.syncState === 'APPLIED')
      if (current(id)) void navigate(`/today?date=${performedDate}&activityId=${result.activityId}`)
      return true
    } catch (reason) {
      if (!current(id)) return false
      const response = reason && typeof reason === 'object' && 'response' in reason ? (reason as { response: Response }).response : null
      let problem: Partial<activity.ProblemDetails> | null = null
      try { problem = response ? await response.clone().json() : null } catch { /* A proxy may return HTML or an empty body. */ }
      if (!current(id)) return false
      const code = problem?.code
      if (response && [400, 413, 415, 422].includes(response.status)) {
        update({ snapshot: null, uncertain: false, blocked: false, error: '기록을 저장하지 못했습니다. 입력을 수정해 주세요.' })
      } else if (response?.status === 409 && code === 'TEMPLATE_VERSION_CONFLICT') {
        update({ snapshot: null, uncertain: false, blocked: false, error: '카테고리 정의가 변경되었습니다. 입력은 보존했으며 최신 항목을 다시 불러왔습니다.' })
        await recordTemplate.refetch()
      } else if (response?.status === 409 && (code === 'TASK_REFERENCE_PENDING' || code === 'TASK_NOT_READY') && problem?.retryable === true) {
        update({ uncertain: true, blocked: false, error: '할 일 정보가 기록 서비스에 반영되는 중입니다. 잠시 뒤 같은 요청으로 다시 확인해 주세요.' })
      } else if (response?.status === 409 && problem?.retryable === false) {
        update({ snapshot: null, uncertain: false, blocked: true, error: '충돌로 저장이 거절되었습니다. 오늘 화면에서 할 일 상태를 확인해 주세요.' })
      } else {
        update({ uncertain: true, blocked: false, error: '서버 응답을 확인하지 못했습니다. 같은 요청으로 결과를 확인해 주세요.' })
      }
      return false
    } finally { if (current(id)) setBusy(false) }
  }
  async function check() {
    if (!saved || busy) return
    setBusy(true); setError('')
    try {
      const value = await apis.activities.getActivity({ activityId: saved.activityId })
      if (!current()) return
      setSaved(value)
      if (value.syncState === 'APPLIED') { await queries.invalidateQueries({ queryKey: ['calendar'] }); if (current()) void navigate(`/today?date=${performedDate}`) }
    } catch { if (current()) setError('동기화 상태를 불러오지 못했습니다.') }
    finally { if (current()) setBusy(false) }
  }
  if (!taskId) return <p role="alert">기록할 할 일을 선택해 주세요.</p>
  if (task.isPending) return <p role="status">할 일을 불러오는 중…</p>
  if (task.isError || task.data.taskType !== type) return <p role="alert">이 기록 화면에 맞는 할 일을 불러오지 못했습니다.</p>
  if (recordTemplate.isPending) return <p role="status">기록 항목을 불러오는 중…</p>
  if (recordTemplate.isError) return <p role="alert">기록 항목이 일정에 반영되는 중이거나 불러오지 못했습니다. <button onClick={() => void recordTemplate.refetch()}>다시 불러오기</button></p>
  if (recordTemplate.data?.linked && !recordTemplate.data.template) return <p role="alert">연결된 기록 항목을 확인하지 못했습니다.</p>
  if (task.data.status === 'COMPLETED' && !snapshot && !saved) return <CompletedTaskRecord taskId={taskId} type={type} />
  if (timerOpen) return <CrimpTimer persist={(record) => submit(false, record)} close={() => setTimerOpen(false)} />
  return <section className="record-page"><header className="record-heading"><button type="button" aria-label="기록 취소" onClick={leave}>‹</button><div><h1>{currentTemplate ? `${currentTemplate.name} 기록` : titles[type]}</h1><p>{task.data.title}</p></div></header>
    {type === 'CLIMBING' && task.data.scheduledDate === seoulToday() && <button type="button" onClick={() => setTimerOpen(true)}>크림프 타이머</button>}
    {saved ? <SyncStatus value={saved} checking={busy} check={() => void check()}/> : <form onSubmit={(e) => { e.preventDefault(); void submit(Boolean(snapshot)) }}>
      <fieldset className="record-inputs" disabled={busy || uncertain}>
      <label>수행일<input type="date" value={performedDate} onChange={(e) => update({ date: e.target.value, snapshot: null })} required/></label>
      {type === 'WORKOUT' ? (
        <><WorkoutFields sets={workout} change={(v) => update({ workout: v, snapshot: null })}/>{currentTemplate && <StudyTemplateFields legend="사용자 기록 항목" definitions={currentTemplate.fields} value={{ fields: workoutFields }} change={(value) => update({ workoutFields: value.fields ?? [], snapshot: null })}/>}</>
      ) : type === 'STUDY' ? (
        <StudyFields definitions={currentTemplate?.fields} value={study} change={(v) => update({ study: v, snapshot: null })}/>
      ) : (
        <><ClimbingFields detail={climbing} change={(v) => update({ climbing: v, snapshot: null })}/>{currentTemplate && <StudyTemplateFields legend="사용자 기록 항목" definitions={currentTemplate.fields} value={{ fields: climbing.fields }} change={(value) => update({ climbing: { ...climbing, fields: value.fields ?? [] }, snapshot: null })}/>}</>
      )}
      {programSession?.canRepeatWeek && <fieldset><legend>{programSession.week}주차 마지막 회차</legend>
        <button type="button" aria-pressed={Boolean(draft.repeatProgramWeek)} onClick={() => update({ repeatProgramWeek: !draft.repeatProgramWeek, snapshot: null })}>이번 주 다시하기</button>
        <p>{draft.repeatProgramWeek ? `기록을 저장하고 ${programSession.week}주차 1회차부터 다시 시작합니다.` : '목표를 채우기 어려웠다면 이번 주를 다시 할 수 있습니다.'}</p>
      </fieldset>}
      <RecordTimeFields start={start} end={end} setStart={(v) => update({ start: v, snapshot: null })} setEnd={(v) => update({ end: v, snapshot: null })}/>
      <label>기록 메모<textarea value={note} onChange={(e) => update({ note: e.target.value, snapshot: null })} /></label>
      </fieldset>
      {templateChanged && currentTemplate && latestTemplate && <TemplateChange before={currentTemplate} after={latestTemplate} study={type === 'STUDY' ? study : type === 'WORKOUT' ? { fields: workoutFields } : { fields: climbing.fields }} apply={applyTemplate} disabled={busy || uncertain} />}
      {draft.previousInputs?.map((previous, index) => <PreviousStudyInput key={index} {...previous} />)}
      {error && <p role="alert">{error}</p>}
      <div className="form-actions"><button className="secondary" type="button" onClick={leave}>{blocked ? '오늘에서 할 일 확인' : '취소'}</button><button className="primary" type="submit" disabled={busy || blocked || (templateChanged && !uncertain)}>{busy ? '저장 중…' : blocked ? '충돌 상태 확인 필요' : uncertain ? '같은 요청 다시 보내기' : draft.repeatProgramWeek ? '기록 저장 · 이번 주 다시하기' : '기록 저장'}</button></div>
    </form>}
    {saved && error && <p role="alert">{error}</p>}
  </section>
}
