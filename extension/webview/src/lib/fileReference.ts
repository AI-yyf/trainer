import { createContext, useContext } from "react";

import type { FileReference } from "../../../../shared/src/fileReference";

export type { FileReference } from "../../../../shared/src/fileReference";

/** Called when the learner clicks a file reference in a reply. Absent on surfaces without an editor. */
export type OpenFileReference = (reference: FileReference) => void;

export const FileReferenceOpenContext = createContext<OpenFileReference | undefined>(undefined);

export function useOpenFileReference(): OpenFileReference | undefined {
  return useContext(FileReferenceOpenContext);
}
