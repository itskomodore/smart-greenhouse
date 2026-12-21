import eco from "@material-symbols/svg-400/outlined/eco.svg?no-inline";
import home from "@material-symbols/svg-400/outlined/home.svg?no-inline";
import potted_plant from "@material-symbols/svg-400/outlined/potted_plant.svg?no-inline";
import water_drop from "@material-symbols/svg-400/outlined/water_drop.svg?no-inline";
import sensors from "@material-symbols/svg-400/outlined/sensors.svg?no-inline";
import notifications from "@material-symbols/svg-400/outlined/notifications.svg?no-inline";
import water_pump from "@material-symbols/svg-400/outlined/water_pump.svg?no-inline";
import schedule from "@material-symbols/svg-400/outlined/schedule.svg?no-inline";
import notifications_active from "@material-symbols/svg-400/outlined/notifications_active.svg?no-inline";
import water_ec from "@material-symbols/svg-400/outlined/water_ec.svg?no-inline";
import thermostat from "@material-symbols/svg-400/outlined/thermostat.svg?no-inline";
import humidity_percentage from "@material-symbols/svg-400/outlined/humidity_percentage.svg?no-inline";
import light_mode from "@material-symbols/svg-400/outlined/light_mode.svg?no-inline";
import sensors_off from "@material-symbols/svg-400/outlined/sensors_off.svg?no-inline";
import help from "@material-symbols/svg-400/outlined/help.svg?no-inline";
import error from "@material-symbols/svg-400/outlined/error.svg?no-inline";
import play_arrow from "@material-symbols/svg-400/outlined/play_arrow.svg?no-inline";
import stop from "@material-symbols/svg-400/outlined/stop.svg?no-inline";
import tune from "@material-symbols/svg-400/outlined/tune.svg?no-inline";
import warning from "@material-symbols/svg-400/outlined/warning.svg?no-inline";
import search from "@material-symbols/svg-400/outlined/search.svg?no-inline";
import refresh from "@material-symbols/svg-400/outlined/refresh.svg?no-inline";
import add from "@material-symbols/svg-400/outlined/add.svg?no-inline";
import north_east from "@material-symbols/svg-400/outlined/north_east.svg?no-inline";
import chevron_right from "@material-symbols/svg-400/outlined/chevron_right.svg?no-inline";
import menu from "@material-symbols/svg-400/outlined/menu.svg?no-inline";
import close from "@material-symbols/svg-400/outlined/close.svg?no-inline";

const icons = {
  eco,
  home,
  potted_plant,
  water_drop,
  sensors,
  notifications,
  water_pump,
  schedule,
  notifications_active,
  water_ec,
  thermostat,
  humidity_percentage,
  light_mode,
  sensors_off,
  help,
  error,
  play_arrow,
  stop,
  tune,
  warning,
  search,
  refresh,
  add,
  north_east,
  chevron_right,
  menu,
  close,
};

export function SymbolIcon({ name, size = 20 }) {
  return (
    <span
      aria-hidden="true"
      className="symbol"
      style={{ width: size, height: size, maskImage: "url(" + icons[name] + ")" }}
    />
  );
}
