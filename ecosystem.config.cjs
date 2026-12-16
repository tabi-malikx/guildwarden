module.exports = {
  apps: [{
    name: 'guildwarden',
    script: './index.js',
    cwd: __dirname,
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    restart_delay: 5000,
    max_memory_restart: '350M',
    kill_timeout: 10000,
    time: true
  }]
};
