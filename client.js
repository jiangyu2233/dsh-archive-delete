/**
 * dsh-archive-delete — browser half.
 *
 * Adds a sidebar Session-row trash button and a matching "..." menu entry
 * beside the shipped archive action. Both open one confirmation dialog; the
 * dialog POSTs the session id to the Host route `/api/archive-delete/delete`.
 *
 * The bundle is written against the browser module table (React only), so it
 * needs no build step and no dependency on another Harness client package.
 */
window.__ModuleLoader__.load({
  id: 'dsh-archive-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'archiveDelete'

    const zh = {
      'menu.delete': '删除会话',
      'actions.delete': '删除会话',
      'dialog.title': '永久删除这个对话？',
      'dialog.description': '“{title}”的会话日志和工作区引用都会被永久删除，正在运行的会话会先停止。此操作不可恢复。',
      'dialog.cancel': '取消',
      'dialog.delete': '删除',
      'dialog.deleting': '正在删除…',
      'dialog.failed': '删除失败，请稍后重试。',
      'dialog.running': '该会话正在运行。',
      'dialog.untitled': '未命名会话',
    }

    const en = {
      'menu.delete': 'Delete session',
      'actions.delete': 'Delete session',
      'dialog.title': 'Permanently delete this conversation?',
      'dialog.description': 'The session log and workspace references for “{title}” will be permanently removed, stopping the session first if it is still running. This cannot be undone.',
      'dialog.cancel': 'Cancel',
      'dialog.delete': 'Delete',
      'dialog.deleting': 'Deleting…',
      'dialog.failed': 'Delete failed. Try again later.',
      'dialog.running': 'This session is still running.',
      'dialog.untitled': 'Untitled session',
    }

    let pendingDelete = null
    const listeners = new Set()
    const setPendingDelete = (value) => {
      pendingDelete = value
      for (const listener of [...listeners]) listener()
    }
    const usePendingDelete = () => {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const listener = () => force(value => value + 1)
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }, [])
      return pendingDelete
    }

    const menuItemStyle = (hover) => ({
      width: '100%',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      boxSizing: 'border-box',
      padding: '8px 10px',
      border: 0,
      borderRadius: '6px',
      background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))' : 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)',
      font: 'inherit',
      fontSize: '13px',
      lineHeight: '18px',
      textAlign: 'left',
      cursor: 'pointer',
    })

    const rowButtonStyle = (hover) => ({
      flex: 'none',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '24px',
      height: '24px',
      padding: 0,
      border: 0,
      borderRadius: '6px',
      background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))' : 'transparent',
      color: hover ? 'var(--dsw-alias-label-primary, inherit)' : 'var(--dsw-alias-label-tertiary, #888)',
      cursor: 'pointer',
    })

    function TrashIcon({ size = 14 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M3 6h18' }),
        h('path', { d: 'M8 6V4h8v2' }),
        h('path', { d: 'M19 6l-1 14H6L5 6' }),
        h('path', { d: 'M10 11v6M14 11v6' }),
      )
    }

    function openDelete(sessionId, displayTitle) {
      setPendingDelete({ sessionId, displayTitle })
    }

    function DeleteMenuItem({ sessionId, displayTitle, useMenuOpenState, t }) {
      const [, setMenuOpen] = useMenuOpenState()
      const [hover, setHover] = React.useState(false)
      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          style: menuItemStyle(hover),
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          onClick: () => {
            setMenuOpen(false)
            openDelete(sessionId, displayTitle)
          },
        },
        h(TrashIcon, { size: 14 }),
        h('span', null, t('menu.delete')),
      )
    }

    function DeleteRowButton({ sessionId, displayTitle, t }) {
      const [hover, setHover] = React.useState(false)
      return h(
        'button',
        {
          type: 'button',
          title: t('actions.delete'),
          'aria-label': t('actions.delete'),
          style: rowButtonStyle(hover),
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          onClick: () => openDelete(sessionId, displayTitle),
        },
        h(TrashIcon, { size: 14 }),
      )
    }

    function DeleteConfirmDialog({ t }) {
      const pending = usePendingDelete()
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)

      React.useEffect(() => {
        if (pending === null) {
          setBusy(false)
          setError(null)
          return
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) setPendingDelete(null)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [pending, busy])

      if (pending === null) return null

      const title = pending.displayTitle || t('dialog.untitled')
      const confirm = async () => {
        setBusy(true)
        setError(null)
        try {
          const response = await fetch('api/archive-delete/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: pending.sessionId }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message || t('dialog.failed'))
          }
          setPendingDelete(null)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('dialog.failed'))
        } finally {
          setBusy(false)
        }
      }

      const dialogStyle = {
        width: 'min(440px, calc(100vw - 48px))',
        boxSizing: 'border-box',
        padding: '20px',
        borderRadius: '16px',
        border: '1px solid var(--dsw-alias-border-l4, #ddd)',
        background: 'var(--dsw-alias-bg-layer-2, #fff)',
        color: 'var(--dsw-alias-label-primary, #222)',
        boxShadow: '0 18px 60px rgba(0, 0, 0, 0.24)',
      }
      const buttonStyle = {
        minWidth: '64px',
        padding: '7px 14px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l4, #ccc)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, inherit)',
        font: 'inherit',
        cursor: 'pointer',
      }

      return h(
        'div',
        {
          role: 'presentation',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 2147483000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0, 0, 0, 0.36)',
          },
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !busy) setPendingDelete(null)
          },
        },
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'dsh-archive-delete-title',
            style: dialogStyle,
          },
          h(
            'h2',
            {
              id: 'dsh-archive-delete-title',
              style: { margin: '0 0 10px', fontSize: '17px', lineHeight: '24px', fontWeight: 600 },
            },
            t('dialog.title'),
          ),
          h(
            'p',
            {
              style: {
                margin: '0 0 16px',
                fontSize: '13px',
                lineHeight: '20px',
                color: 'var(--dsw-alias-label-secondary, #555)',
                overflowWrap: 'anywhere',
              },
            },
            t('dialog.description', { title }),
          ),
          error !== null && h(
            'div',
            {
              role: 'alert',
              style: {
                marginBottom: '12px',
                fontSize: '12px',
                lineHeight: '18px',
                color: 'var(--dsw-alias-state-error-primary, #c33)',
              },
            },
            error,
          ),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                autoFocus: true,
                style: buttonStyle,
                onClick: () => setPendingDelete(null),
              },
              t('dialog.cancel'),
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                style: {
                  ...buttonStyle,
                  color: 'var(--dsw-alias-state-error-primary, #c33)',
                  borderColor: 'var(--dsw-alias-state-error-primary, #c33)',
                  opacity: busy ? 0.6 : 1,
                },
                onClick: confirm,
              },
              busy ? t('dialog.deleting') : t('dialog.delete'),
            ),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-archive-delete: dictionaries')
        ctx.effect(() => () => { setPendingDelete(null) }, 'dsh-archive-delete: dialog state')

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'archive-delete',
          order: 460,
          locale: NS,
        }, DeleteMenuItem))

        ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.row.action',
          id: 'archive-delete',
          order: 300,
          locale: NS,
        }, DeleteRowButton))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'archive-delete-dialog',
          locale: NS,
        }, DeleteConfirmDialog))
      },
    }
  },
})
