const { spaceId, spaceName } = __VERIFY_CONFIG__;
const spaces = await listTaskSpaces();
const targets = spaces.filter(
	(s) =>
		(typeof spaceId === 'number' && s.id === spaceId) ||
		(typeof spaceName === 'string' && s.name === spaceName),
);

const cleaned = [];
for (const entry of targets) {
	const task = await taskSpace(entry.id);
	await task.finish({ keep: [] });
	cleaned.push(entry.id);
}

console.log('@@RESULT ' + JSON.stringify({ cleaned }));
