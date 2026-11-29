/** Ephemeral dock surfaces owned by global panels, outside all Sessions. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { DockController, type LayoutState, type TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { pageAddress } from './contract/seed.ts'

class PanelDock extends DockController {
  override closeTab(tabId: TabId): void {
    super.closeTab(tabId)
    if (Object.keys(this.getSnapshot().state.tabs).length === 0) this.setExpanded(false)
  }
}

/** Owns independent native docks and published layout snapshots for global right-sidebar panels. */
export class SidebarRightPanelSurfaces {
  private readonly docks = new Map<MainPanelId, { dock: PanelDock; release: () => void }>()
  /** Registered panel layouts, keyed by global panel id and removed when their dock is released. */
  readonly source = createSnapshotStore<ReadonlyMap<MainPanelId, LayoutState>>(new Map())

  /**
   * Create and publish a global panel's independent dock.
   * @param panelId - global panel key.
   * @returns a disposer that unsubscribes and removes only this registration's dock.
   */
  register(panelId: MainPanelId): () => void {
    if (this.docks.has(panelId)) throw new Error(`sidebarRight: panel ${panelId} is already registered`)
    const dock = new PanelDock()
    const entry = { dock, release: dock.subscribe(() => { this.publish(panelId, dock.getSnapshot().state) }) }
    this.docks.set(panelId, entry)
    this.publish(panelId, dock.getSnapshot().state)
    return () => {
      if (this.docks.get(panelId) !== entry) return
      entry.release()
      this.docks.delete(panelId)
      this.publish(panelId)
    }
  }

  /**
   * Return a global panel's live native dock.
   * @param panelId - global panel key.
   * @returns the registered dock controller.
   */
  dock(panelId: MainPanelId): PanelDock {
    const entry = this.docks.get(panelId)
    if (entry === undefined) throw new Error(`sidebarRight: no registered dock for panel ${panelId}`)
    return entry.dock
  }

  /**
   * Open registered content as the panel's active tab and expand its dock.
   * @param panelId - global panel key.
   * @param kind - registered body key.
   * @param title - localized tab title.
   */
  open(panelId: MainPanelId, kind: string, title: string): void {
    const dock = this.dock(panelId)
    dock.openContent({ kind, title, contentId: pageAddress(kind) })
    if (!dock.getSnapshot().state.expanded) dock.setMode('push')
    dock.setExpanded(true)
  }

  /** Release every dock subscription and clear all published panel layouts. */
  dispose(): void {
    for (const entry of this.docks.values()) entry.release()
    this.docks.clear()
    this.source.set(new Map())
  }

  private publish(panelId: MainPanelId, state?: LayoutState): void {
    const next = new Map(this.source.getSnapshot())
    if (state === undefined) next.delete(panelId)
    else next.set(panelId, state)
    this.source.set(next)
  }
}
