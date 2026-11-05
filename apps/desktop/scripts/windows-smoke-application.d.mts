/** Run the same assembled Windows app at an install-sized path and clean its private copy. */
export function withWindowsSmokeApplication<T>(application: string, action: (directory: string) => Promise<T>): Promise<T>
