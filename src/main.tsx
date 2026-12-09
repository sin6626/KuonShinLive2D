/// <reference types="vite/client" />
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
// 文楷只引 Regular 一个字重（按 unicode-range 切片，浏览器只下载用到的字）；不要引全字重的 style.css
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css';
import './ui/styles/tokens.css';
import './ui/styles/app.css';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('index.html 缺少 #root');

// 不包 StrictMode：开发态双挂载会让引擎重复 attach 同一块画布
createRoot(root).render(<App />);
