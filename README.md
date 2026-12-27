# AHU Digital Twin

An interactive 3D digital twin of an air handling unit (AHU) that runs in the browser. I modeled the unit in Blender and brought it to life with Three.js, where simulated sensor data updates it live.

> **Note:** This is a personal portfolio project. All data is simulated. It is not connected to any real building or equipment.

**Live demo:** [Digital twin](https://yusufemreyildiz1.github.io/ahu-digital-twin/) · [Building console](https://yusufemreyildiz1.github.io/ahu-digital-twin/building-control.html)

## What it does

- **Digital twin (`index.html`)**: set the temperature, fan speed and operating mode, and watch the 3D unit respond. The fan spins, the coils light up and the airflow streamers move.
- **Building console (`building-control.html`)**: browse a sample building floor by floor, monitor its equipment and edit graphic pages. The same 3D unit is embedded here.

The AI assistant and the Excel/CSV import in the console are scripted demos.

## Run it

You need Python 3 and an internet connection.

**Windows:** double-click `serve.cmd`.

**Any system:**

```bash
python -m http.server 8770
```

Then open http://127.0.0.1:8770/index.html or http://127.0.0.1:8770/building-control.html.

## How it was made

I built the 3D model in Blender. The web application was developed with AI-assisted development.

**Built with:** Blender, Three.js, HTML, CSS, JavaScript
