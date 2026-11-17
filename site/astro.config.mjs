import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import sitemap from '@astrojs/sitemap';

const github = 'https://github.com/xetxezarreta/opsh';

export default defineConfig({
  site: 'https://opsh.dev',
  trailingSlash: 'always',
  integrations: [
    starlight({
      title: 'opsh',
      description:
        'Operator Shell — a terminal AI assistant for Linux servers. Describe an operational task, choose the hosts it may touch, review the plan, and watch commands run over SSH.',
      logo: {
        src: './src/assets/opsh-icon.svg',
        alt: 'opsh',
      },
      favicon: '/favicon.svg',
      disable404Route: true,
      customCss: ['./src/styles/starlight.css'],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: github,
        },
      ],
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Documentation', link: '/docs/' },
            { label: 'Install', link: '/docs/install/' },
            { label: 'Getting started', link: '/docs/getting-started/' },
            { label: 'Configuration', link: '/docs/configuration/' },
            { label: 'Hosts and targets', link: '/docs/hosts/' },
            { label: 'Models', link: '/docs/models/' },
          ],
        },
        {
          label: 'Using opsh',
          items: [
            { label: 'TUI', link: '/docs/tui/' },
            { label: 'Security model', link: '/docs/security/' },
          ],
        },
        {
          label: 'Project',
          items: [
            { label: 'Architecture', link: '/docs/architecture/' },
            { label: 'Development', link: '/docs/development/' },
            { label: 'GitHub', link: github },
          ],
        },
      ],
      head: [
        {
          tag: 'script',
          attrs: {},
          content:
            "try{if(localStorage.getItem('starlight-theme')===null){localStorage.setItem('starlight-theme','dark');document.documentElement.dataset.theme='dark'}}catch(e){}",
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image', content: 'https://opsh.dev/assets/social-preview.png' },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image:width', content: '1280' },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image:height', content: '640' },
        },
        {
          tag: 'meta',
          attrs: { name: 'twitter:card', content: 'summary_large_image' },
        },
        {
          tag: 'meta',
          attrs: { name: 'theme-color', content: '#151412' },
        },
      ],
    }),
    sitemap(),
  ],
});
