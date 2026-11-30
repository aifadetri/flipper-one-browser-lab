# Flipper One 2507. Загрузочная среда браузерного стенда

Этот комплект подготавливает initramfs для официального ARM64-ядра и диска Flipper One build 2507. Ядро и выбранный подтом Flipper OS загружаются из своих образов. Для Desktop комплект добавляет TigerVNC и KWin X11 на временную файловую систему /run. Plasma и её приложения берутся из выбранного образа.

## Собрать initramfs

На Linux установите Python 3 и dpkg-deb. На macOS понадобится Python 3 и системный bsdtar. Из корня комплекта выполните

```sh
python3 build.py --out initramfs-2507.gz
```

Список пакетов с SHA-256 находится в packages.json. Параметр --cache указывает папку для загрузок. В bin лежат три статических ARM64-помощника, исходники в src. Их можно пересобрать командой `sh rebuild-helpers.sh`. Для этого нужен кросс-компилятор aarch64-linux-musl-gcc или совместимый компилятор в переменной CC. После сборки помощников повторите build.py.

## Загрузка

Для диагностики достаточно ядра и initramfs. Для работы с приложениями подключите полный диск или корневой Btrfs как первый virtio-blk. Параметры ядра для быстрого запуска Desktop

```text
console=tty0 console=hvc0 rdinit=/init nokaslr transparent_hugepage=never f1lab.root=auto f1lab.profile=Desktop f1lab.quick=1 fstab=no
```

Добавьте `f1lab.epoch` с текущим временем Unix в секундах для проверки сертификатов гостевым Linux. Параметр `f1lab.profile` выбирает записанный на диске подтом. Быстрый режим запускает штатные FlipCTL и plasmashell напрямую, поднимает DHCP и пользовательскую сессию D-Bus. Для загрузки systemd опустите `f1lab.quick=1` и добавьте `systemd.wants=serial-getty@hvc0.service`. Подтома @home, boot, @var-log и @var-cache монтируются до передачи управления корневой системе.

Для AppImage комплект загружает модуль FUSE из пакета ядра. Перед запуском FlipCTL среда поднимает системный Sway в режиме headless с программной отрисовкой. Это позволяет открыть первое приложение на медленном виртуальном процессоре в пределах таймаута FlipCTL. У каждого приложения остаётся свой выход Sway. В быстром режиме журнал панели доступен в `/tmp/flipctl.log`.

Быстрый режим размещает `/tmp` в оперативной памяти. Сеанс KDE хранит кэш в `/run/user/1000/kde-cache`. Пользовательские настройки Plasma и установленные приложения сохраняются в томе home.

Для быстрых профилей в конфигурации браузерного V86 можно задать `cpu_clock: {mode: 'normal', rate: 0.25}`. Это даёт приложениям больше реального времени на холодный запуск до истечения таймаутов контроллера. При таком коэффициенте часы гостя за четыре секунды хоста проходят одну секунду.

## Порты устройства

Клиенты предназначены для ARM64 v64 с `virtio_console:true` и четырьмя стандартными портами. Порт 0 служит консолью hvc0. Порт 1 доставляет приложения в /home/user/Apps, сверяет размер и SHA-256 и запускает файл через flipctl open от пользователя устройства. Размер файла до 64 МиБ.

Порт 2 запрашивает кадры и отправляет кнопки оригинальному FlipCTL на 127.0.0.1:8899. Он управляет виртуальными источниками BAT0/USB и гостевым Ethernet-интерфейсом virtio. Для профиля Desktop он также переключает выход XRandR и записывает название разъёма в /run/flipper-lab/display. Порт 3 соединяет noVNC с 127.0.0.1:5900 гостевой системы.

```js
const applications = new GuestAppPort(vm);
await applications.ready({timeout: 360000});
await applications.install(file);
await applications.openWhenReady(file.name);

const panel = new StockPanel(vm);
const {x,y,w,h,grey} = await panel.frame();
await panel.key('ok', true);
await panel.key('ok', false);
await panel.setPower(92, true);
await panel.setEthernet(false);
await applications.openWhenReady(file.name);
await panel.setEthernet(true);
await panel.setDisplay('usb-c');

const desktop = new RFB(container, new StockDesktopChannel(vm), {shared:true});
desktop.scaleViewport = true;
await panel.sync();
```

Вызов sync сбрасывает буферы гостевого ядра перед остановкой виртуальной машины. При отключении монитора завершите соединение noVNC и вызовите setDisplay('off'). Для повторного подключения создайте новый канал. При закрытии страницы освободите объекты через desktop.disconnect(), applications.close() и panel.close().

Параметры питания задают целый уровень от 0 до 100 и наличие питания USB-C. В виртуальной машине, где изначально пуст класс источников питания, среда предоставляет только для чтения `/sys/class/power_supply/BAT0` и `USB`, а также отправляет гостевое уведомление power_supply при изменении. Начальные значения — 75% и питание от батареи. Отключение Ethernet выключает интерфейс и убирает его адрес и маршруты. Быстрый профиль заново получает DHCP при подключении кабеля. Установка приложений через порт 1 и дисплеи работают при отключённом Ethernet.

Параметры лицензий и адреса соответствующих исходников собраны в licenses. Авторы дистрибутива сохраняют права на ядро, модули и пакеты.
