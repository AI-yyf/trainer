import { createDomainStore } from "./createDomainStore";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import type { BootstrapData, PersistedWorkbenchState } from "../lib/types";
import type { ResourceRestoreContext } from "./types";

export interface LibraryStoreState {
  resources: BootstrapData["resources"];
  deletedResources?: BootstrapData["deletedResources"];
  resourceSearch?: BootstrapData["resourceSearch"];
  resourceSearchMode: PersistedWorkbenchState["resourceSearchMode"];
  resourceOrganizationPending?: { pending: true; operationCount?: number };
  resourceRestoreContext?: ResourceRestoreContext;
  setResourceRestoreContext: (context?: ResourceRestoreContext) => void;
  setResourceOrganizationPending: (
    pending?: { pending: true; operationCount?: number },
  ) => void;
}

export function createInitialLibrarySlice() {
  const neutral = createNeutralBootstrapData("offline");
  return {
    resources: neutral.resources,
    deletedResources: neutral.deletedResources,
    resourceSearch: neutral.resourceSearch,
    resourceSearchMode: "lexical" as PersistedWorkbenchState["resourceSearchMode"],
    resourceOrganizationPending: undefined as { pending: true; operationCount?: number } | undefined,
    resourceRestoreContext: undefined as ResourceRestoreContext | undefined,
  };
}

export const useLibraryStore = createDomainStore<LibraryStoreState>((set) => ({
  ...createInitialLibrarySlice(),
  setResourceRestoreContext: (resourceRestoreContext) => set({ resourceRestoreContext }),
  setResourceOrganizationPending: (resourceOrganizationPending) =>
    set({ resourceOrganizationPending }),
}));
