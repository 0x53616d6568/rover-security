export type UserRole = "superadmin" | "admin" | "user";

export interface RoverBinding {
  roverId: string;
  macMask: string;
  userId: string;
  connectionCount: number;
  activeConnection: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ManagementUser {
  id: string;
  name: string;
  role: UserRole;
  createdBy?: string | null;
  activeRoverId?: string | null;
  createdAt: string;
  /** Local-only fallback password; backend users do not expose this. */
  password?: string;
}
