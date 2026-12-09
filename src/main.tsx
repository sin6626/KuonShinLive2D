import { createLive2DEngine } from './engine/index.ts';

const root = document.getElementById('root');
if (root) {
	document.documentElement.style.height = '100%';
	document.body.style.margin = '0';
	document.body.style.height = '100%';
	document.body.style.background = '#110e1b';
	root.style.width = '100%';
	root.style.height = '100%';
	root.style.background =
		'radial-gradient(ellipse 70% 60% at 92% -6%, rgba(246, 234, 208, 0.07), transparent 70%), #110e1b';

	const canvas = document.createElement('canvas');
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	canvas.style.display = 'block';
	root.replaceChildren(canvas);

	const engine = createLive2DEngine();
	engine.attach(canvas);
}
