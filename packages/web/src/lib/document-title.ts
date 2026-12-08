export const APP_NAME = "Chat AI Workbench";

export function documentTitle(pageTitle?: string): string {
	return pageTitle === undefined || pageTitle === ""
		? APP_NAME
		: `${pageTitle} - ${APP_NAME}`;
}
