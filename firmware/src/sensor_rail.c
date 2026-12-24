/* Sensor rail control - see sensor_rail.h */

#include <zephyr/kernel.h>
#include <zephyr/device.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/pm/device.h>
#include <zephyr/logging/log.h>
#include <errno.h>

#include "sensor_rail.h"
#include "lidar.h"

LOG_MODULE_REGISTER(sensor_rail, CONFIG_LOG_DEFAULT_LEVEL);

static const struct gpio_dt_spec sensor_en =
	GPIO_DT_SPEC_GET(DT_PATH(zephyr_user), sensor_en_gpios);
static const struct device *const sensor_uart =
	DEVICE_DT_GET(DT_ALIAS(lidar_uart));

static bool rail_on;
static bool stop_pending;
static atomic_t failures;

/*
 * Suspending the nRF UARTE applies its "sleep" pinctrl state, which
 * disconnects TX/RX (input buffer off, no pull). That is what makes the
 * rail cut safe: nothing can leak into the powered-down sensor via R7.
 */
static int uart_park(void)
{
	int ret = pm_device_action_run(sensor_uart, PM_DEVICE_ACTION_SUSPEND);

	if (ret == -EALREADY) {
		ret = 0;
	}
	if (ret) {
		LOG_ERR("UART suspend failed (%d)", ret);
	}
	return ret;
}

static int uart_wake(void)
{
	int ret = pm_device_action_run(sensor_uart, PM_DEVICE_ACTION_RESUME);

	if (ret == -EALREADY) {
		ret = 0;
	}
	if (ret) {
		LOG_ERR("UART resume failed (%d)", ret);
	}
	return ret;
}

int sensor_rail_init(void)
{
	int ret;

	if (!gpio_is_ready_dt(&sensor_en)) {
		LOG_ERR("SENSOR_EN GPIO not ready");
		return -ENODEV;
	}
	if (!device_is_ready(sensor_uart)) {
		LOG_ERR("sensor UART not ready");
		return -ENODEV;
	}

	ret = gpio_pin_configure_dt(&sensor_en, GPIO_OUTPUT_INACTIVE);
	if (ret) {
		LOG_ERR("SENSOR_EN configure failed (%d)", ret);
		return ret;
	}
	rail_on = false;

	/* The UART driver comes up active (TX idle high) - park it right away. */
	return uart_park();
}

int sensor_rail_on(void)
{
	int ret;

	if (stop_pending && sensor_rail_off()) {
		return -EIO;
	}
	if (rail_on) {
		return 0;
	}

	/* A failed GPIO write leaves the actual state unknown: force shutdown. */
	rail_on = true;
	ret = gpio_pin_set_dt(&sensor_en, 1);
	if (!ret) {
		k_sleep(K_MSEC(CONFIG_SNOWGAUGE_RAIL_SETTLE_MS));
		ret = uart_wake();
	}
	if (!ret) {
		ret = lidar_start();
	}
	if (ret) {
		atomic_inc(&failures);
		LOG_ERR("sensor startup failed (%d)", ret);
		(void)sensor_rail_off();
	}
	return ret;
}

int sensor_rail_off(void)
{
	if (!rail_on && !stop_pending) {
		return 0;
	}

	int park = uart_park();
	int ret = -EIO;

	if (park) {
		atomic_inc(&failures);
	}

	for (int i = 0; i < 3; i++) {
		ret = gpio_pin_set_dt(&sensor_en, 0);
		if (!ret) {
			rail_on = false;
			break;
		}
		atomic_inc(&failures);
		LOG_ERR("SENSOR_EN off failed (%d)", ret);
		k_sleep(K_MSEC(5));
	}
	stop_pending = ret || park;
	return ret ? ret : park;
}

unsigned int sensor_rail_failures(void)
{
	return atomic_get(&failures);
}

bool sensor_rail_is_on(void)
{
	return rail_on;
}
