export const PROJECTLESS_ID = '__projectless__';

export interface SidebarThreadRef {
  id: string;
  cwd?: string | null;
}

/**
 * Sidebar group for a thread.
 * A task the user started without choosing a project stays unbound even when
 * the runtime records the default workspace as cwd and that path is a saved project.
 */
export const sidebarProjectIdForThread = (
  thread: SidebarThreadRef,
  unboundThreadIds: ReadonlySet<string>,
  projectIdForCwd: (cwd: string) => string,
): string => {
  if (unboundThreadIds.has(thread.id) || !thread.cwd?.trim()) return PROJECTLESS_ID;
  return projectIdForCwd(thread.cwd.trim());
};

export interface SidebarCwdResolution {
  isEphemeral: (path: string) => boolean;
  savedProjectId: (path: string) => string | undefined;
  mainCheckout: (path: string) => string | undefined;
  projectIdForPath: (path: string) => string;
}

/**
 * Sidebar project for a workspace path.
 * Build output, app data, and other ephemeral directories never become their
 * own project. A linked task worktree stays with its saved checkout. A path
 * that is not a saved project stays unbound instead of inventing a folder.
 */
export const sidebarProjectIdForCwd = (
  cwd: string,
  resolve: SidebarCwdResolution,
): string => {
  const path = cwd.trim();
  if (!path) return PROJECTLESS_ID;
  if (resolve.isEphemeral(path)) {
    const main = resolve.mainCheckout(path);
    if (main && !resolve.isEphemeral(main)) {
      const saved = resolve.savedProjectId(main);
      if (saved && saved !== PROJECTLESS_ID) return saved;
    }
    return PROJECTLESS_ID;
  }
  return resolve.savedProjectId(path) ?? resolve.projectIdForPath(path);
};

export interface ResolveDefaultNewTaskProjectParams {
  activeProjectId?: string;
  lastNewTaskProjectId: string;
  lastProjectId: string;
  savedProjectIds: ReadonlySet<string>;
  isArchived: (id: string) => boolean;
}

/**
 * Resolve which project a newly created task should bind to by default.
 * Inherits the active non-archived project when the user is currently working
 * inside one; otherwise preserves an explicit "不选择项目" (`PROJECTLESS_ID`)
 * choice across sessions and falls back to `lastProjectId` when no new-task
 * preference has been recorded yet.
 */
export const resolveDefaultNewTaskProjectId = ({
  activeProjectId,
  lastNewTaskProjectId,
  lastProjectId,
  savedProjectIds,
  isArchived,
}: ResolveDefaultNewTaskProjectParams): string => {
  if (
    activeProjectId
    && activeProjectId !== PROJECTLESS_ID
    && savedProjectIds.has(activeProjectId)
    && !isArchived(activeProjectId)
  ) {
    return activeProjectId;
  }
  if (lastNewTaskProjectId === PROJECTLESS_ID) return PROJECTLESS_ID;
  if (lastNewTaskProjectId) {
    return savedProjectIds.has(lastNewTaskProjectId) && !isArchived(lastNewTaskProjectId)
      ? lastNewTaskProjectId
      : PROJECTLESS_ID;
  }
  if (lastProjectId && savedProjectIds.has(lastProjectId) && !isArchived(lastProjectId)) {
    return lastProjectId;
  }
  return PROJECTLESS_ID;
};
