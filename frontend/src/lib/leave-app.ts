/** Hand the whole page to another address. Its own module so a test can stand in for it. */
export const leaveApp = (address: string): void => window.location.assign(address);
