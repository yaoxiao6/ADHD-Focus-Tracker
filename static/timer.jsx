// Timer view: one card per task, grouped into vertically stacked boxes.
// Exactly one card runs (Relax when nothing else does). Cards and boxes are arranged by dragging.
(function (FT) {
  const { useState, useRef, useMemo } = React;

  // ---- layout helpers: layout = [{id, name, task_ids}] top to bottom ----

  function buildLayout(boxes, tasks) {
    // Server older than v0.0.4 (not restarted yet): show everything in one unsaved box.
    if (!boxes) return [{ id: 0, name: "Tasks", task_ids: tasks.map((t) => t.id) }];
    return boxes.map((b) => ({
      id: b.id,
      name: b.name,
      task_ids: tasks.filter((t) => t.box_id === b.id).map((t) => t.id), // tasks arrive sorted by position
    }));
  }

  // Move card `taskId` into box `boxId`, before card `beforeId` (null = at the end).
  function moveCard(layout, taskId, boxId, beforeId) {
    const out = layout.map((b) => ({ ...b, task_ids: b.task_ids.filter((id) => id !== taskId) }));
    const box = out.find((b) => b.id === boxId);
    const i = beforeId == null ? -1 : box.task_ids.indexOf(beforeId);
    box.task_ids.splice(i < 0 ? box.task_ids.length : i, 0, taskId);
    return out;
  }

  const sameLayout = (a, b) =>
    a.length === b.length && a.every((x, i) => x.id === b[i].id && x.task_ids.join() === b[i].task_ids.join());

  // Is dropping `taskId` at {boxId, beforeId} a no-op (it's already there)?
  function isNoop(layout, taskId, target) {
    return sameLayout(moveCard(layout, taskId, target.boxId, target.beforeId), layout);
  }

  // ---- components ----

  function TaskCard({ task, tags, act, secs, running, sessionSecs, onStart, onRename, onColor, onArchive, dragging, dnd }) {
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState(task.name);
    const isRelax = !!task.is_system;

    const commit = () => {
      setEditing(false);
      if (name.trim() && name.trim() !== task.name) onRename(name.trim());
      else setName(task.name);
    };

    return (
      <div
        className={"card" + (running ? " running" : "") + (isRelax ? " relax" : "") + (dragging ? " dragging" : "")}
        style={{ "--task": task.color }}
        onClick={() => !running && !editing && onStart()}
        title={running ? "Running · drag to move" : "Click to start · drag to move"}
        draggable={!editing}
        {...dnd}
      >
        <div className="card-head">
          <label className="swatch" onClick={(e) => e.stopPropagation()} title="Change color">
            <input type="color" value={task.color} onChange={(e) => onColor(e.target.value)} />
          </label>
          {editing ? (
            <input
              className="rename"
              autoFocus
              value={name}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setName(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit();
                if (e.key === "Escape") { setName(task.name); setEditing(false); }
              }}
            />
          ) : (
            <span className="name">{task.name}</span>
          )}
          {!isRelax && !editing && (
            <span className="actions" onClick={(e) => e.stopPropagation()}>
              <button className="icon" title="Rename" onClick={() => setEditing(true)}>✎</button>
              <button
                className="icon"
                title="Delete (history is kept)"
                onClick={() => confirm(`Delete "${task.name}"? Its history stays in analytics.`) && onArchive()}
              >✕</button>
            </span>
          )}
        </div>
        {!isRelax && <FT.TagChips task={task} tags={tags} act={act} />}
        <div className="clock mono">{FT.hms(secs)}</div>
        <div className="sub">
          {running ? <>● running · this session {FT.hms(sessionSecs)}</> : <>today</>}
        </div>
      </div>
    );
  }

  function AddTask({ onAdd, nextColor }) {
    const [name, setName] = useState("");
    const submit = (e) => {
      e.preventDefault();
      if (name.trim()) onAdd(name.trim(), nextColor).then(() => setName(""));
    };
    return (
      <form className="card add" onSubmit={submit}>
        <input placeholder="New task…" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" disabled={!name.trim()}>Add</button>
      </form>
    );
  }

  function BoxHead({ box, secs, count, canDelete, act, autoEdit, onEdited, dnd }) {
    const [editing, setEditing] = useState(!!autoEdit);
    const [name, setName] = useState(box.name);
    const commit = () => {
      setEditing(false);
      onEdited();
      if (name.trim() && name.trim() !== box.name) act(FT.api.updateBox(box.id, { name: name.trim() }));
      else setName(box.name);
    };
    return (
      <div className="box-head" draggable={!editing} title="Drag to move this box" {...dnd}>
        <span className="grip" aria-hidden="true">⠿</span>
        {editing ? (
          <input
            className="rename" autoFocus value={name}
            onFocus={(e) => autoEdit && e.target.select()}
            onChange={(e) => setName(e.target.value)} onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") { setName(box.name); setEditing(false); onEdited(); }
            }}
          />
        ) : (
          <span className="box-name" onDoubleClick={() => setEditing(true)} title="Double-click to rename">{box.name}</span>
        )}
        {!editing && <span className="box-total mono muted">{count ? FT.hms(secs) : ""}</span>}
        {!editing && (
          <span className="actions">
            <button className="icon" title="Rename box" onClick={() => setEditing(true)}>✎</button>
            {canDelete && (
              <button
                className="icon" title="Delete box (cards move to the box above)"
                onClick={() =>
                  (!count || confirm(`Delete box "${box.name}"? Its ${count} card${count > 1 ? "s" : ""} move to the neighbouring box.`)) &&
                  act(FT.api.deleteBox(box.id))
                }
              >✕</button>
            )}
          </span>
        )}
      </div>
    );
  }

  FT.TimerView = function TimerView({ state, elapsed, act }) {
    const { tasks, tags, running, today, now, boxes } = state;
    const runningSessionSecs = now - running.start_ts + elapsed;
    const nextColor = FT.nextColor(tasks);
    const runningTask = tasks.find((t) => t.id === running.task_id);
    const taskById = useMemo(() => Object.fromEntries(tasks.map((t) => [t.id, t])), [tasks]);

    // Drag state. `pending` holds a just-dropped layout until the server confirms it (no snap-back).
    const serverLayout = useMemo(() => buildLayout(boxes, tasks), [boxes, tasks]);
    const [pending, setPending] = useState(null);
    const [drag, setDrag] = useState(null);           // {type: "card"|"box", id}
    const [cardTarget, setCardTarget] = useState(null); // {boxId, beforeId} placeholder position
    const [boxOrder, setBoxOrder] = useState(null);   // live box order (ids) while dragging a box
    const [editBoxId, setEditBoxId] = useState(null);
    const dragRef = useRef(null);
    const phHeight = useRef(0);

    const base = pending || serverLayout;
    const layout = boxOrder ? boxOrder.map((id) => base.find((b) => b.id === id)).filter(Boolean) : base;

    const secsOf = (id) => (today[id] || 0) + (id === running.task_id ? elapsed : 0);

    const commit = (next) => {
      if (sameLayout(next, serverLayout)) return;
      setPending(next);
      act(FT.api.setLayout(next.map((b) => ({ id: b.id, task_ids: b.task_ids })))).finally(() => setPending(null));
    };

    const endDrag = () => {
      dragRef.current = null;
      setDrag(null);
      setCardTarget(null);
      setBoxOrder(null);
    };

    const startDrag = (e, type, id, imageEl) => {
      e.stopPropagation();
      const d = (dragRef.current = { type, id });
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", `${type}:${id}`); // Firefox needs data to start a drag
      if (imageEl) {
        const r = imageEl.getBoundingClientRect();
        e.dataTransfer.setDragImage(imageEl, e.clientX - r.left, e.clientY - r.top);
      }
      // Changing the DOM inside dragstart cancels the drag in some browsers; do it next tick.
      setTimeout(() => {
        if (dragRef.current !== d) return; // drag already ended
        setDrag({ type, id });
        if (type === "box") setBoxOrder(base.map((b) => b.id));
      }, 0);
    };

    const setTarget = (t) => {
      const d = dragRef.current;
      const next = t && isNoop(base, d.id, t) ? null : t;
      setCardTarget((cur) =>
        cur === next || (cur && next && cur.boxId === next.boxId && cur.beforeId === next.beforeId) ? cur : next);
    };

    // Card hovered by a dragged card: placeholder goes before or after it (by horizontal midpoint).
    const cardDnd = (task, boxId, ids) => ({
      onDragStart: (e) => {
        phHeight.current = e.currentTarget.offsetHeight;
        startDrag(e, "card", task.id);
      },
      onDragEnd: endDrag,
      onDragOver: (e) => {
        const d = dragRef.current;
        if (!d || d.type !== "card") return; // box drags bubble up to the box
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        if (d.id === task.id) return setTarget(null);
        const r = e.currentTarget.getBoundingClientRect();
        const before = e.clientX < r.left + r.width / 2;
        if (before) return setTarget({ boxId, beforeId: task.id });
        const rest = ids.filter((id) => id !== d.id);
        setTarget({ boxId, beforeId: rest[rest.indexOf(task.id) + 1] ?? null });
      },
    });

    const boxDnd = (box) => ({
      onDragOver: (e) => {
        const d = dragRef.current;
        if (!d) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (d.type === "card") {
          // Over empty space in a box: a card from another box goes to its end.
          const from = base.find((b) => b.task_ids.includes(d.id));
          if (from && from.id !== box.id && !(cardTarget && cardTarget.boxId === box.id)) {
            setTarget({ boxId: box.id, beforeId: null });
          }
          return;
        }
        if (d.id === box.id || !boxOrder) return;
        const r = e.currentTarget.getBoundingClientRect();
        const before = e.clientY < r.top + r.height / 2;
        const order = boxOrder.filter((id) => id !== d.id);
        const i = order.indexOf(box.id) + (before ? 0 : 1);
        order.splice(i, 0, d.id);
        if (order.join() !== boxOrder.join()) setBoxOrder(order);
      },
    });

    // Drops anywhere inside the view commit what the preview shows.
    const onDrop = (e) => {
      const d = dragRef.current;
      if (!d) return;
      e.preventDefault();
      if (d.type === "card" && cardTarget) commit(moveCard(base, d.id, cardTarget.boxId, cardTarget.beforeId));
      if (d.type === "box" && boxOrder) commit(layout);
      endDrag();
    };

    const placeholder = (key) => (
      <div key={key} className="card placeholder" style={{ minHeight: phHeight.current }} />
    );

    const addBox = () =>
      act(FT.api.createBox(`Box ${layout.length + 1}`).then((b) => { setEditBoxId(b.id); return b; }));

    return (
      <div
        className={"timer" + (drag ? " is-dragging" : "")}
        onDragOver={(e) => dragRef.current && e.preventDefault()}
        onDrop={onDrop}
      >
        {!boxes && (
          <div className="error">
            The server is running older code. Restart it (Ctrl+C, then <code>python3 server.py</code>) to enable boxes and dragging.
          </div>
        )}
        <div className="toolbar">
          <div className="now-playing">
            {runningTask && (
              <>
                <span className="dot" style={{ background: runningTask.color }} />
                <strong>{runningTask.name}</strong>
                <span className="mono muted"> {FT.hms(runningSessionSecs)}</span>
              </>
            )}
          </div>
          <button className="stop" disabled={runningTask && runningTask.is_system} onClick={() => act(FT.api.stop())}>
            ■ Stop all
          </button>
        </div>
        <div className="boxes">
          {layout.map((box) => {
            const ids = box.task_ids.filter((id) => taskById[id]);
            const showPh = drag && drag.type === "card" && cardTarget && cardTarget.boxId === box.id;
            const items = [];
            for (const id of ids) {
              if (showPh && cardTarget.beforeId === id) items.push(placeholder("ph"));
              const t = taskById[id];
              const isRunning = id === running.task_id;
              items.push(
                <TaskCard
                  key={id}
                  task={t}
                  tags={tags}
                  act={act}
                  running={isRunning}
                  secs={secsOf(id)}
                  sessionSecs={runningSessionSecs}
                  dragging={drag && drag.type === "card" && drag.id === id}
                  dnd={cardDnd(t, box.id, ids)}
                  onStart={() => act(FT.api.start(id))}
                  onRename={(name) => act(FT.api.updateTask(id, { name }))}
                  onColor={(color) => act(FT.api.updateTask(id, { color }))}
                  onArchive={() => act(FT.api.archiveTask(id))}
                />
              );
            }
            if (showPh && cardTarget.beforeId == null) items.push(placeholder("ph"));
            const total = ids.reduce((s, id) => s + secsOf(id), 0);
            return (
              <section
                key={box.id}
                className={"box" + (drag && drag.type === "box" && drag.id === box.id ? " dragging" : "")}
                {...boxDnd(box)}
              >
                <BoxHead
                  key={box.name}
                  box={box}
                  secs={total}
                  count={ids.length}
                  canDelete={layout.length > 1}
                  act={act}
                  autoEdit={editBoxId === box.id}
                  onEdited={() => setEditBoxId(null)}
                  dnd={{
                    onDragStart: (e) => startDrag(e, "box", box.id, e.currentTarget.parentElement),
                    onDragEnd: endDrag,
                  }}
                />
                <div className="grid">
                  {items}
                  {!ids.length && !showPh && <div className="box-empty muted small">Drag cards here</div>}
                  <AddTask nextColor={nextColor} onAdd={(name, color) => act(FT.api.createTask(name, color, box.id))} />
                </div>
              </section>
            );
          })}
        </div>
        <button className="add-box" onClick={addBox}>+ New box</button>
      </div>
    );
  };
})(window.FT);
